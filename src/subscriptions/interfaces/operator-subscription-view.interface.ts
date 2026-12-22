import type { SubscriptionView } from './subscription-view.interface';

export interface OperatorSubscriptionView extends SubscriptionView {
  readonly version: number;
}
