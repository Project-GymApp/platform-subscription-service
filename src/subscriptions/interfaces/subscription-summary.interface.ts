import type { Subscription } from '../entities/subscription.entity';

/** A gym's subscription in a list of gyms. */
export interface SubscriptionSummary extends Pick<Subscription, 'tenantId' | 'state' | 'period'> {
  readonly plan: { readonly id: string; readonly name: string };
}
