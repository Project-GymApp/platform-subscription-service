import type { Subscription } from '../entities/subscription.entity';

export interface SubscriptionSummary extends Pick<Subscription, 'tenantId' | 'state' | 'period'> {
  readonly plan: { readonly id: string; readonly name: string };
}
