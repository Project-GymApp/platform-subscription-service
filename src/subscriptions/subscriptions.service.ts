import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type EntityManager, In } from 'typeorm';
import { ApiError } from '../common/errors/api-error';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import { Metrics } from '../observability/metrics';
import type { PlanView } from '../plans/interfaces/plan-view.interface';
import { PlansService } from '../plans/plans.service';
import { SubscriptionChange } from './entities/subscription-change.entity';
import { Subscription } from './entities/subscription.entity';
import type { Actor } from './interfaces/actor.interface';
import type { SubscriptionChangeView } from './interfaces/subscription-change-view.interface';
import type { SubscriptionSummary } from './interfaces/subscription-summary.interface';
import type { Terms } from './interfaces/terms.interface';
import { changeViewOf, priceFor } from './subscriptions.mapper';

type Period = Subscription['period'];

/** Moves with plan, period and state, whoever changes them; never with the reconciler's `gym_suspension`. */
const NEXT_VERSION = { version: () => 'version + 1', updatedAt: () => 'now()' };

/** Who the gym's own trail names: its staff member, Virtue without saying who, or the system. */
function attribution(actor: Actor) {
  if (actor.type === 'STAFF') return { actorType: 'STAFF', actorStaffId: actor.staffId } as const;
  return { actorType: actor.type === 'OPERATOR' ? 'VIRTUE' : 'SYSTEM', actorStaffId: null } as const;
}

/**
 * One subscription per gym, and its history. Every operation
 * is one transaction in the gym's own context: the row, the history row and
 * the outbox event commit together or not at all. The unique
 * `tenant_id` is what makes two concurrent attaches one subscription.
 *
 * Suspending the gym is NOT done here: cancelling records the intent
 * (`gym_suspension` differs from `state`) and the reconciler tells Organization
 * so a commit failure can never leave a suspended gym with an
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

  /** The subscriptions of these gyms, for a page of the console; a gym without one is absent. */
  async summaries(tenantIds: string[]): Promise<SubscriptionSummary[]> {
    return this.transaction.platform(async (em) => {
      const subs = await em.findBy(Subscription, { tenantId: In(tenantIds) });
      const names = await this.plans.namesIn(em, subs.map((s) => s.planId));
      return subs.map((s) => ({ tenantId: s.tenantId, state: s.state, plan: { id: s.planId, name: names.get(s.planId) ?? '' }, period: s.period }));
    });
  }

  /** Everything that happened to a gym's subscription, newest first. */
  async changes(tenantId: string): Promise<SubscriptionChangeView[]> {
    return this.transaction.run(tenantId, async (em) => {
      const changes = await em.find(SubscriptionChange, { where: { tenantId }, order: { occurredAt: 'DESC', id: 'DESC' } });
      const names = await this.plans.namesIn(em, changes.flatMap((c) => [c.fromPlanId, c.toPlanId]));
      return changes.map((c) => changeViewOf(c, names));
    });
  }

  /**
   * Creates the gym's subscription, or returns the one it has (idempotent).
   * `requireOffered` is false for a sign-up: a plan withdrawn between
   * submit and confirm is still honoured.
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
      await this.outbox.announce(em, { tenantId, eventType: 'subscription.activated', ...attribution(actor), payload: { tenantId, planName: plan.name } });
      this.metrics.change('ACTIVATED');
      return { subscription: sub, created: true };
    });
  }

  /** Moves to another plan and/or period, effective at once. An operator names the version read; the gym does not. */
  async change(tenantId: string, planId: string, period: Period, actor: Actor, version?: number): Promise<Subscription> {
    return this.transaction.run(tenantId, async (em) => {
      const current = await this.lock(em, tenantId, version);
      if (current.state === 'CANCELLED') throw ApiError.conflict('already-cancelled', 'The subscription is cancelled');
      if (current.planId === planId && current.period === period) throw ApiError.conflict('no-change', 'Already on that plan and period');
      const from = await this.plans.getIn(em, current.planId);
      const to = await this.plans.getIn(em, planId);
      // Staying on a withdrawn plan and changing only the period is allowed; moving to one is not.
      if (!to || (to.status !== 'OFFERED' && current.planId !== planId)) throw ApiError.unprocessable('plan-not-offered', 'That plan is not offered');
      await em.update(Subscription, { id: current.id }, { planId, period, ...NEXT_VERSION });
      await this.record(em, current, 'CHANGED', from, to, current.period, period, actor);
      await this.outbox.announce(em, {
        tenantId,
        eventType: 'subscription.changed',
        ...attribution(actor),
        payload: { tenantId, fromPlan: from?.name ?? null, toPlan: to.name },
      });
      this.metrics.change('CHANGED');
      return em.findOneByOrFail(Subscription, { id: current.id });
    });
  }

  /** Cancels. The gym's suspension follows through the reconciler. */
  async cancel(tenantId: string, actor: Actor): Promise<Subscription> {
    return this.transaction.run(tenantId, async (em) => {
      const current = await this.lock(em, tenantId);
      if (current.state === 'CANCELLED') throw ApiError.conflict('already-cancelled', 'The subscription is already cancelled');
      await em.update(Subscription, { id: current.id }, { state: 'CANCELLED', ...NEXT_VERSION });
      const plan = await this.plans.getIn(em, current.planId);
      await this.record(em, current, 'CANCELLED', plan, undefined, current.period, undefined, actor);
      await this.outbox.announce(em, {
        tenantId,
        eventType: 'subscription.cancelled',
        ...attribution(actor),
        payload: { tenantId },
      });
      this.metrics.change('CANCELLED');
      return em.findOneByOrFail(Subscription, { id: current.id });
    });
  }

  /** Virtue restores a cancelled subscription, optionally on another plan or period. */
  async restore(tenantId: string, actor: Actor, version: number, planId?: string, period?: Period): Promise<Subscription> {
    return this.transaction.run(tenantId, async (em) => {
      const current = await this.lock(em, tenantId, version);
      if (current.state !== 'CANCELLED') throw ApiError.conflict('not-cancelled', 'The subscription is not cancelled');
      const toPlanId = planId ?? current.planId;
      const toPeriod = period ?? current.period;
      const plan = await this.plans.getIn(em, toPlanId);
      if (!plan || (plan.status !== 'OFFERED' && toPlanId !== current.planId)) throw ApiError.unprocessable('plan-not-offered', 'That plan is not offered');
      await em.update(Subscription, { id: current.id }, { state: 'ACTIVE', planId: toPlanId, period: toPeriod, ...NEXT_VERSION });
      await this.record(em, current, 'RESTORED', undefined, plan, current.period, toPeriod, actor);
      await this.outbox.announce(em, { tenantId, eventType: 'subscription.activated', ...attribution(actor), payload: { tenantId, planName: plan.name } });
      this.metrics.change('RESTORED');
      return em.findOneByOrFail(Subscription, { id: current.id });
    });
  }

  /** Records that Organization acknowledged the suspension or its lifting; only if the state still wants it. */
  async markSuspension(tenantId: string, subscriptionId: string, state: Subscription['state'], value: 'APPLIED' | 'LIFTED'): Promise<void> {
    await this.transaction.run(tenantId, (em) => em.update(Subscription, { id: subscriptionId, state }, { gymSuspension: value, updatedAt: () => 'now()' }));
  }

  private async lock(em: EntityManager, tenantId: string, version?: number): Promise<Subscription> {
    const sub = await em.findOne(Subscription, { where: { tenantId }, lock: { mode: 'pessimistic_write' } });
    if (!sub) throw ApiError.notFound();
    if (version !== undefined && sub.version !== version) throw ApiError.preconditionFailed();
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
      actorOperatorId: actor.type === 'OPERATOR' ? actor.operatorId : null,
      occurredAt: () => 'now()',
    });
  }
}
