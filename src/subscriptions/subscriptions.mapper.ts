import { ApiError } from '../common/errors/api-error';
import type { PlanView } from '../plans/interfaces/plan-view.interface';
import type { Subscription } from './entities/subscription.entity';
import type { SubscriptionView } from './interfaces/subscription-view.interface';

export const priceFor = (plan: PlanView, period: Subscription['period']): string => (period === 'MONTHLY' ? plan.monthlyPrice : plan.yearlyPrice);

export function viewOf(sub: Subscription, plan: PlanView): SubscriptionView {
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

export function publicPlan(p: PlanView, held?: string) {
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

export function requirePlan(plan: PlanView | undefined): PlanView {
  if (!plan) throw ApiError.notFound();
  return plan;
}
