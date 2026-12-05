import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors/api-error';
import type { EntityManager } from 'typeorm';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import { Metrics } from '../observability/metrics';
import type { PlanView } from '../plans/interfaces/plan-view.interface';
import { PlansService } from '../plans/plans.service';
import type { Actor } from './interfaces/actor.interface';
import type { Period, State, Subscription } from './interfaces/subscription.interface';
import type { Terms } from './interfaces/terms.interface';
import { priceFor } from './subscriptions.mapper';

interface Row {
  id: string;
  tenant_id: string;
  plan_id: string;
  period: Period;
  state: State;
  started_at: Date;
  terms_version: string | null;
  gym_suspension: 'APPLIED' | 'LIFTED';
}

const COLUMNS = 'id, tenant_id, plan_id, period, state, started_at, terms_version, gym_suspension';

const toSubscription = (r: Row): Subscription => ({
  id: r.id,
  tenantId: r.tenant_id,
  planId: r.plan_id,
  period: r.period,
  state: r.state,
  startedAt: r.started_at,
  termsVersion: r.terms_version,
  gymSuspension: r.gym_suspension,
});

/**
 * One subscription per gym, and its history (FR-012-FR-016). Every operation
 * is one transaction in the gym's own context: the row, the history row and
 * the outbox event commit together or not at all (001 FR-039). The unique
 * `tenant_id` is what makes two concurrent attaches one subscription.
 *
 * Suspending the gym is NOT done here: cancelling records the intent
 * (`gym_suspension` differs from `state`) and the reconciler tells Organization
 * (research R-607), so a commit failure can never leave a suspended gym with an
 * active subscription.
 */
@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly plans: PlansService,
    private readonly metrics: Metrics,
    private readonly outbox: OutboxService,
    private readonly transaction: TenantTransaction,
  ) {}

  async get(tenantId: string): Promise<Subscription | undefined> {
    return this.transaction.run(tenantId, async (em) => {
      const rows: Row[] = await em.query(`SELECT ${COLUMNS} FROM subscriptions WHERE tenant_id = $1`, [tenantId]);
      return rows[0] ? toSubscription(rows[0]) : undefined;
    });
  }

  /**
   * Creates the gym's subscription, or returns the one it has (idempotent,
   * FR-012). `requireOffered` is false for a sign-up: a plan withdrawn between
   * submit and confirm is still honoured (edge case).
   */
  async activate(
    tenantId: string,
    planId: string,
    period: Period,
    actor: Actor,
    opts: { requireOffered: boolean; terms?: Terms },
  ): Promise<{ subscription: Subscription; created: boolean }> {
    return this.transaction.run(tenantId, async (em) => {
      const plan = await this.plans.getIn(em, planId);
      if (!plan || (opts.requireOffered && plan.status !== 'OFFERED')) throw ApiError.unprocessable('plan-not-offered', 'That plan is not offered');
      const now = new Date();
      const inserted: Row[] = await em.query(
        `INSERT INTO subscriptions (id, tenant_id, plan_id, period, state, started_at, terms_version, terms_accepted_at)
         VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6, $7)
         ON CONFLICT (tenant_id) DO NOTHING RETURNING ${COLUMNS}`,
        [randomUUID(), tenantId, planId, period, now, opts.terms?.version ?? null, opts.terms?.acceptedAt ?? null],
      );
      if (!inserted[0]) {
        const rows: Row[] = await em.query(`SELECT ${COLUMNS} FROM subscriptions WHERE tenant_id = $1`, [tenantId]);
        return { subscription: toSubscription(rows[0]), created: false };
      }
      const sub = toSubscription(inserted[0]);
      await this.record(em, sub, 'ACTIVATED', undefined, plan, undefined, period, actor);
      await this.outbox.announce(em, { tenantId, eventType: 'subscription.activated', actorStaffId: null, payload: { tenantId, planName: plan.name } });
      this.metrics.change('ACTIVATED');
      return { subscription: sub, created: true };
    });
  }

  /** Moves to another plan and/or period, effective at once (FR-013). */
  async change(tenantId: string, planId: string, period: Period, actor: Actor): Promise<Subscription> {
    return this.transaction.run(tenantId, async (em) => {
      const current = await this.lock(em, tenantId);
      if (current.state === 'CANCELLED') throw ApiError.conflict('already-cancelled', 'The subscription is cancelled');
      if (current.planId === planId && current.period === period) throw ApiError.conflict('no-change', 'Already on that plan and period');
      // One connection: one query at a time.
      const from = await this.plans.getIn(em, current.planId);
      const to = await this.plans.getIn(em, planId);
      // Staying on a withdrawn plan and changing only the period is allowed; moving to one is not.
      if (!to || (to.status !== 'OFFERED' && current.planId !== planId)) throw ApiError.unprocessable('plan-not-offered', 'That plan is not offered');
      const [rows]: [Row[], number] = await em.query(
        `UPDATE subscriptions SET plan_id = $2, period = $3, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
        [current.id, planId, period],
      );
      await this.record(em, current, 'CHANGED', from, to, current.period, period, actor);
      await this.outbox.announce(em, {
        tenantId,
        eventType: 'subscription.changed',
        actorStaffId: actor.type === 'STAFF' ? actor.staffId : null,
        payload: { tenantId, fromPlan: from?.name ?? null, toPlan: to.name },
      });
      this.metrics.change('CHANGED');
      return toSubscription(rows[0]);
    });
  }

  /** Cancels. The gym's suspension follows through the reconciler (R-607). */
  async cancel(tenantId: string, actor: Actor): Promise<Subscription> {
    return this.transaction.run(tenantId, async (em) => {
      const current = await this.lock(em, tenantId);
      if (current.state === 'CANCELLED') throw ApiError.conflict('already-cancelled', 'The subscription is already cancelled');
      const [rows]: [Row[], number] = await em.query(
        `UPDATE subscriptions SET state = 'CANCELLED', updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
        [current.id],
      );
      const plan = await this.plans.getIn(em, current.planId);
      await this.record(em, current, 'CANCELLED', plan, undefined, current.period, undefined, actor);
      await this.outbox.announce(em, {
        tenantId,
        eventType: 'subscription.cancelled',
        actorStaffId: actor.type === 'STAFF' ? actor.staffId : null,
        payload: { tenantId },
      });
      this.metrics.change('CANCELLED');
      return toSubscription(rows[0]);
    });
  }

  /** Virtue restores a cancelled subscription, optionally on another plan or period. */
  async restore(tenantId: string, actor: Actor, planId?: string, period?: Period): Promise<Subscription> {
    return this.transaction.run(tenantId, async (em) => {
      const current = await this.lock(em, tenantId);
      if (current.state !== 'CANCELLED') throw ApiError.conflict('not-cancelled', 'The subscription is not cancelled');
      const toPlanId = planId ?? current.planId;
      const toPeriod = period ?? current.period;
      const plan = await this.plans.getIn(em, toPlanId);
      if (!plan || (plan.status !== 'OFFERED' && toPlanId !== current.planId)) throw ApiError.unprocessable('plan-not-offered', 'That plan is not offered');
      const [rows]: [Row[], number] = await em.query(
        `UPDATE subscriptions SET state = 'ACTIVE', plan_id = $2, period = $3, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
        [current.id, toPlanId, toPeriod],
      );
      await this.record(em, current, 'RESTORED', undefined, plan, current.period, toPeriod, actor);
      await this.outbox.announce(em, { tenantId, eventType: 'subscription.activated', actorStaffId: null, payload: { tenantId, planName: plan.name } });
      this.metrics.change('RESTORED');
      return toSubscription(rows[0]);
    });
  }

  /** Records that Organization acknowledged the suspension or its lifting; only if the state still wants it. */
  async markSuspension(tenantId: string, subscriptionId: string, state: State, value: 'APPLIED' | 'LIFTED'): Promise<void> {
    await this.transaction.run(tenantId, (em) =>
      em.query(`UPDATE subscriptions SET gym_suspension = $3, updated_at = now() WHERE id = $1 AND state = $2`, [subscriptionId, state, value]),
    );
  }

  private async lock(em: EntityManager, tenantId: string): Promise<Subscription> {
    const rows: Row[] = await em.query(`SELECT ${COLUMNS} FROM subscriptions WHERE tenant_id = $1 FOR UPDATE`, [tenantId]);
    if (!rows[0]) throw ApiError.notFound();
    return toSubscription(rows[0]);
  }

  private async record(
    em: EntityManager,
    sub: Subscription,
    kind: 'ACTIVATED' | 'CHANGED' | 'CANCELLED' | 'RESTORED',
    from: PlanView | undefined,
    to: PlanView | undefined,
    fromPeriod: Period | undefined,
    toPeriod: Period | undefined,
    actor: Actor,
  ): Promise<void> {
    const shown = to && toPeriod ? priceFor(to, toPeriod) : null;
    await em.query(
      `INSERT INTO subscription_changes
         (id, tenant_id, subscription_id, kind, from_plan_id, to_plan_id, from_period, to_period, price_shown, currency, actor_type, actor_staff_id, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())`,
      [
        randomUUID(),
        sub.tenantId,
        sub.id,
        kind,
        from?.id ?? null,
        to?.id ?? null,
        fromPeriod ?? null,
        toPeriod ?? null,
        shown,
        to?.currency ?? from?.currency ?? null,
        actor.type,
        actor.type === 'STAFF' ? actor.staffId : null,
      ],
    );
  }
}
