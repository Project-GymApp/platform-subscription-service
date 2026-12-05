import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { ApiError } from '../common/errors/api-error';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import { Metrics } from '../observability/metrics';
import type { PlanView } from '../plans/interfaces/plan-view.interface';
import { PlansService } from '../plans/plans.service';
import { SubscriptionChange } from './entities/subscription-change.entity';
import { Subscription } from './entities/subscription.entity';
import type { Actor } from './interfaces/actor.interface';
import type { Terms } from './interfaces/terms.interface';
import { priceFor } from './subscriptions.mapper';

type Period = Subscription['period'];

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
    return this.transaction.run(tenantId, async (em) => (await em.findOneBy(Subscription, { tenantId })) ?? undefined);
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
      // A concurrent attach for the same gym loses on the unique tenant_id and inserts nothing.
      const { raw } = await em
        .createQueryBuilder()
        .insert()
        .into(Subscription)
        .values({
          id: randomUUID(),
          tenantId,
          planId,
          period,
          state: 'ACTIVE',
          startedAt: new Date(),
          termsVersion: opts.terms?.version ?? null,
          termsAcceptedAt: opts.terms?.acceptedAt ?? null,
        })
        .orIgnore()
        .returning('id')
        .execute();
      const sub = await em.findOneByOrFail(Subscription, { tenantId });
      if ((raw as unknown[]).length === 0) return { subscription: sub, created: false };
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
      const from = await this.plans.getIn(em, current.planId);
      const to = await this.plans.getIn(em, planId);
      // Staying on a withdrawn plan and changing only the period is allowed; moving to one is not.
      if (!to || (to.status !== 'OFFERED' && current.planId !== planId)) throw ApiError.unprocessable('plan-not-offered', 'That plan is not offered');
      await em.update(Subscription, { id: current.id }, { planId, period, updatedAt: () => 'now()' });
      await this.record(em, current, 'CHANGED', from, to, current.period, period, actor);
      await this.outbox.announce(em, {
        tenantId,
        eventType: 'subscription.changed',
        actorStaffId: actor.type === 'STAFF' ? actor.staffId : null,
        payload: { tenantId, fromPlan: from?.name ?? null, toPlan: to.name },
      });
      this.metrics.change('CHANGED');
      return em.findOneByOrFail(Subscription, { id: current.id });
    });
  }

  /** Cancels. The gym's suspension follows through the reconciler (R-607). */
  async cancel(tenantId: string, actor: Actor): Promise<Subscription> {
    return this.transaction.run(tenantId, async (em) => {
      const current = await this.lock(em, tenantId);
      if (current.state === 'CANCELLED') throw ApiError.conflict('already-cancelled', 'The subscription is already cancelled');
      await em.update(Subscription, { id: current.id }, { state: 'CANCELLED', updatedAt: () => 'now()' });
      const plan = await this.plans.getIn(em, current.planId);
      await this.record(em, current, 'CANCELLED', plan, undefined, current.period, undefined, actor);
      await this.outbox.announce(em, {
        tenantId,
        eventType: 'subscription.cancelled',
        actorStaffId: actor.type === 'STAFF' ? actor.staffId : null,
        payload: { tenantId },
      });
      this.metrics.change('CANCELLED');
      return em.findOneByOrFail(Subscription, { id: current.id });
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
      await em.update(Subscription, { id: current.id }, { state: 'ACTIVE', planId: toPlanId, period: toPeriod, updatedAt: () => 'now()' });
      await this.record(em, current, 'RESTORED', undefined, plan, current.period, toPeriod, actor);
      await this.outbox.announce(em, { tenantId, eventType: 'subscription.activated', actorStaffId: null, payload: { tenantId, planName: plan.name } });
      this.metrics.change('RESTORED');
      return em.findOneByOrFail(Subscription, { id: current.id });
    });
  }

  /** Records that Organization acknowledged the suspension or its lifting; only if the state still wants it. */
  async markSuspension(tenantId: string, subscriptionId: string, state: Subscription['state'], value: 'APPLIED' | 'LIFTED'): Promise<void> {
    await this.transaction.run(tenantId, (em) => em.update(Subscription, { id: subscriptionId, state }, { gymSuspension: value, updatedAt: () => 'now()' }));
  }

  private async lock(em: EntityManager, tenantId: string): Promise<Subscription> {
    const sub = await em.findOne(Subscription, { where: { tenantId }, lock: { mode: 'pessimistic_write' } });
    if (!sub) throw ApiError.notFound();
    return sub;
  }

  private async record(
    em: EntityManager,
    sub: Subscription,
    kind: SubscriptionChange['kind'],
    from: PlanView | undefined,
    to: PlanView | undefined,
    fromPeriod: Period | undefined,
    toPeriod: Period | undefined,
    actor: Actor,
  ): Promise<void> {
    await em.insert(SubscriptionChange, {
      id: randomUUID(),
      tenantId: sub.tenantId,
      subscriptionId: sub.id,
      kind,
      fromPlanId: from?.id ?? null,
      toPlanId: to?.id ?? null,
      fromPeriod: fromPeriod ?? null,
      toPeriod: toPeriod ?? null,
      priceShown: to && toPeriod ? priceFor(to, toPeriod) : null,
      currency: to?.currency ?? from?.currency ?? null,
      actorType: actor.type,
      actorStaffId: actor.type === 'STAFF' ? actor.staffId : null,
      occurredAt: () => 'now()',
    });
  }
}
