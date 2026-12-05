import { ApiError } from '../common/errors/api-error';
import type { Plan } from '../plans/interfaces/plan.interface';
import { type Subscription, priceFor } from './subscriptions';

/** A gym's subscription as the staff and operator surfaces show it (contracts/staff-api.md). */
export interface SubscriptionView {
  readonly state: string;
  readonly plan: { readonly id: string; readonly name: string; readonly description: string };
  readonly period: string;
  readonly price: { readonly amount: string; readonly currency: string };
  readonly since: string;
  readonly termsVersion: string | null;
  readonly suspension: 'applied' | 'pending' | 'none';
}

export function viewOf(sub: Subscription, plan: Plan): SubscriptionView {
  const cancelled = sub.state === 'CANCELLED';
  return {
    state: sub.state,
    plan: { id: plan.id, name: plan.name, description: plan.description },
    period: sub.period,
    price: { amount: priceFor(plan, sub.period), currency: plan.currency },
    since: sub.startedAt.toISOString(),
    termsVersion: sub.termsVersion,
    // What Organization has been told: a cancelled gym is suspended once acknowledged; an active one has nothing pending.
    suspension: cancelled ? (sub.gymSuspension === 'APPLIED' ? 'applied' : 'pending') : sub.gymSuspension === 'APPLIED' ? 'pending' : 'none',
  };
}

export function publicPlan(p: Plan, held?: string) {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    monthlyPrice: p.monthlyPrice,
    yearlyPrice: p.yearlyPrice,
    currency: p.currency,
    ...(p.status === 'WITHDRAWN' && p.id === held ? { withdrawn: true } : {}),
  };
}

export function requirePlan(plan: Plan | undefined): Plan {
  if (!plan) throw ApiError.notFound();
  return plan;
}
