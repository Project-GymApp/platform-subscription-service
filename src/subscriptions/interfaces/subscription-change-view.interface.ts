import type { SubscriptionChange } from '../entities/subscription-change.entity';

type Named = { readonly id: string; readonly name: string };

/** One change in a subscription's history, for operators. The gym's staff are `GYM`, never named. */
export interface SubscriptionChangeView extends Pick<SubscriptionChange, 'kind' | 'fromPeriod' | 'toPeriod'> {
  readonly fromPlan: Named | null;
  readonly toPlan: Named | null;
  readonly price: { readonly amount: string; readonly currency: string } | null;
  readonly actor: { readonly type: 'OPERATOR'; readonly id: string } | { readonly type: 'SERVER' | 'GYM' | 'SIGNUP' };
  readonly occurredAt: string;
}
