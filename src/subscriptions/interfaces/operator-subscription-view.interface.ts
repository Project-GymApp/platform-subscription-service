import type { SubscriptionView } from './subscription-view.interface';

/** A gym's subscription as an operator changes it: with the version to send back. */
export interface OperatorSubscriptionView extends SubscriptionView {
  readonly version: number;
}
