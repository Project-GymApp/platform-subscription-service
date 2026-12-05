import { Injectable } from '@nestjs/common';
import { OrganizationClient } from '../clients/organization.client';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { Logger, errorCode } from '../observability/logging';
import { Subscription } from './entities/subscription.entity';
import { SubscriptionsService } from './subscriptions.service';

/**
 * Makes Organization agree with the subscription (research R-607): a
 * `CANCELLED` subscription has its gym suspended by cause `SUBSCRIPTION`, an
 * `ACTIVE` one has that cause lifted - and only that cause, so a suspension
 * Virtue applied for another reason survives a restore (FR-014).
 *
 * The need is written in the subscription row (`gym_suspension` differing from
 * `state`) in the same transaction as the change, so it survives anything; this
 * only delivers it. Idempotent: Organization's C29 answers 204 either way.
 * A gym Organization does not know (404) cannot be fixed by retrying and is
 * logged, not looped on.
 */
const BATCH = 50;

@Injectable()
export class Reconciler {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly log = new Logger('reconciler');

  constructor(
    private readonly organization: OrganizationClient,
    private readonly subscriptions: SubscriptionsService,
    private readonly transaction: TenantTransaction,
  ) {}

  start(intervalMs: number): void {
    this.timer = setInterval(() => void this.sweep(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Delivers one gym's pending suspension or lifting; true when nothing is pending afterwards. */
  async reconcile(sub: Subscription): Promise<boolean> {
    const want = sub.state === 'CANCELLED' ? 'APPLIED' : 'LIFTED';
    if (sub.gymSuspension === want) return true;
    const answer = want === 'APPLIED' ? await this.organization.suspend(sub.tenantId) : await this.organization.lift(sub.tenantId);
    if (answer.outcome !== 'ok') {
      if (answer.outcome === 'refused') this.log.error('organization refused a suspension change', { tenantId: sub.tenantId, detail: String(answer.status) });
      return false;
    }
    await this.subscriptions.markSuspension(sub.tenantId, sub.id, sub.state, want);
    return true;
  }

  async reconcileGym(tenantId: string): Promise<Subscription | undefined> {
    const sub = await this.subscriptions.get(tenantId);
    if (sub) await this.reconcile(sub);
    return this.subscriptions.get(tenantId);
  }

  /** One pass over the gyms whose two columns disagree. Never throws. */
  async sweep(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const gyms = await this.transaction.platform(async (em) =>
        (
          await em
            .createQueryBuilder(Subscription, 's')
            .select('s.tenantId', 'tenantId')
            .where("(s.state = 'CANCELLED') <> (s.gymSuspension = 'APPLIED')")
            .orderBy('s.updatedAt')
            .limit(BATCH)
            .getRawMany<{ tenantId: string }>()
        ).map((r) => r.tenantId),
      );
      for (const tenantId of gyms) await this.reconcileGym(tenantId);
    } catch (err) {
      this.log.warn('reconcile pass failed', { detail: errorCode(err) });
    } finally {
      this.running = false;
    }
  }
}
