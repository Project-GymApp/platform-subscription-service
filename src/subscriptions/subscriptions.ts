import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors/api-error';
import { type Tx, withTenant } from '../database/db';
import { announce } from '../messaging/outbox';
import { Metrics } from '../observability/metrics';
import type { Plan } from '../plans/interfaces/plan.interface';
import { PlansService } from '../plans/plans.service';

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
export type Period = 'MONTHLY' | 'YEARLY';
export type State = 'ACTIVE' | 'CANCELLED';

export type Actor =
  | { readonly type: 'STAFF'; readonly staffId: string }
  | { readonly type: 'OPERATOR' }
  | { readonly type: 'SIGNUP' };

export interface Subscription {
  readonly id: string;
  readonly tenantId: string;
  readonly planId: string;
  readonly period: Period;
  readonly state: State;
  readonly startedAt: Date;
  readonly termsVersion: string | null;
  readonly gymSuspension: 'APPLIED' | 'LIFTED';
}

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

export const priceFor = (plan: Plan, period: Period): string => (period === 'MONTHLY' ? plan.monthlyPrice : plan.yearlyPrice);

export interface Terms {
  readonly version: string;
  readonly acceptedAt: Date;
}

@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly plans: PlansService,
    private readonly metrics: Metrics,
  ) {}

  async get(tenantId: string): Promise<Subscription | undefined> {
    return withTenant(tenantId, async (tx) => {
      const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM subscriptions WHERE tenant_id = $1`, [tenantId]);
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
    return withTenant(tenantId, async (tx) => {
      const plan = await this.plans.getIn(tx, planId);
      if (!plan || (opts.requireOffered && plan.status !== 'OFFERED')) throw ApiError.unprocessable('plan-not-offered', 'That plan is not offered');
      const now = new Date();
      const inserted = await tx.query<Row>(
        `INSERT INTO subscriptions (id, tenant_id, plan_id, period, state, started_at, terms_version, terms_accepted_at)
         VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6, $7)
         ON CONFLICT (tenant_id) DO NOTHING RETURNING ${COLUMNS}`,
        [randomUUID(), tenantId, planId, period, now, opts.terms?.version ?? null, opts.terms?.acceptedAt ?? null],
      );
      if (!inserted.rows[0]) {
        const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM subscriptions WHERE tenant_id = $1`, [tenantId]);
        return { subscription: toSubscription(rows[0]), created: false };
      }
      const sub = toSubscription(inserted.rows[0]);
      await this.record(tx, sub, 'ACTIVATED', undefined, plan, undefined, period, actor);
      await announce(tx, { tenantId, eventType: 'subscription.activated', actorStaffId: null, payload: { tenantId, planName: plan.name } });
      this.metrics.change('ACTIVATED');
      return { subscription: sub, created: true };
    });
  }

  /** Moves to another plan and/or period, effective at once (FR-013). */
  async change(tenantId: string, planId: string, period: Period, actor: Actor): Promise<Subscription> {
    return withTenant(tenantId, async (tx) => {
      const current = await this.lock(tx, tenantId);
      if (current.state === 'CANCELLED') throw ApiError.conflict('already-cancelled', 'The subscription is cancelled');
      if (current.planId === planId && current.period === period) throw ApiError.conflict('no-change', 'Already on that plan and period');
      const [from, to] = await Promise.all([this.plans.getIn(tx, current.planId), this.plans.getIn(tx, planId)]);
      // Staying on a withdrawn plan and changing only the period is allowed; moving to one is not.
      if (!to || (to.status !== 'OFFERED' && current.planId !== planId)) throw ApiError.unprocessable('plan-not-offered', 'That plan is not offered');
      const { rows } = await tx.query<Row>(
        `UPDATE subscriptions SET plan_id = $2, period = $3, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
        [current.id, planId, period],
      );
      await this.record(tx, current, 'CHANGED', from, to, current.period, period, actor);
      await announce(tx, {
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
    return withTenant(tenantId, async (tx) => {
      const current = await this.lock(tx, tenantId);
      if (current.state === 'CANCELLED') throw ApiError.conflict('already-cancelled', 'The subscription is already cancelled');
      const { rows } = await tx.query<Row>(
        `UPDATE subscriptions SET state = 'CANCELLED', updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
        [current.id],
      );
      const plan = await this.plans.getIn(tx, current.planId);
      await this.record(tx, current, 'CANCELLED', plan, undefined, current.period, undefined, actor);
      await announce(tx, {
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
    return withTenant(tenantId, async (tx) => {
      const current = await this.lock(tx, tenantId);
      if (current.state !== 'CANCELLED') throw ApiError.conflict('not-cancelled', 'The subscription is not cancelled');
      const toPlanId = planId ?? current.planId;
      const toPeriod = period ?? current.period;
      const plan = await this.plans.getIn(tx, toPlanId);
      if (!plan || (plan.status !== 'OFFERED' && toPlanId !== current.planId)) throw ApiError.unprocessable('plan-not-offered', 'That plan is not offered');
      const { rows } = await tx.query<Row>(
        `UPDATE subscriptions SET state = 'ACTIVE', plan_id = $2, period = $3, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
        [current.id, toPlanId, toPeriod],
      );
      await this.record(tx, current, 'RESTORED', undefined, plan, current.period, toPeriod, actor);
      await announce(tx, { tenantId, eventType: 'subscription.activated', actorStaffId: null, payload: { tenantId, planName: plan.name } });
      this.metrics.change('RESTORED');
      return toSubscription(rows[0]);
    });
  }

  /** Records that Organization acknowledged the suspension or its lifting; only if the state still wants it. */
  async markSuspension(tenantId: string, subscriptionId: string, state: State, value: 'APPLIED' | 'LIFTED'): Promise<void> {
    await withTenant(tenantId, (tx) =>
      tx.query(`UPDATE subscriptions SET gym_suspension = $3, updated_at = now() WHERE id = $1 AND state = $2`, [subscriptionId, state, value]),
    );
  }

  private async lock(tx: Tx, tenantId: string): Promise<Subscription> {
    const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM subscriptions WHERE tenant_id = $1 FOR UPDATE`, [tenantId]);
    if (!rows[0]) throw ApiError.notFound();
    return toSubscription(rows[0]);
  }

  private async record(
    tx: Tx,
    sub: Subscription,
    kind: 'ACTIVATED' | 'CHANGED' | 'CANCELLED' | 'RESTORED',
    from: Plan | undefined,
    to: Plan | undefined,
    fromPeriod: Period | undefined,
    toPeriod: Period | undefined,
    actor: Actor,
  ): Promise<void> {
    const shown = to && toPeriod ? priceFor(to, toPeriod) : null;
    await tx.query(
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
