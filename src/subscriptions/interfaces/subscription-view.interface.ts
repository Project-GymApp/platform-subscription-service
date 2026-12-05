/** A gym's subscription as the staff and operator surfaces show it. */
export interface SubscriptionView {
  readonly state: string;
  readonly plan: { readonly id: string; readonly name: string; readonly description: string };
  readonly period: string;
  readonly price: { readonly amount: string; readonly currency: string };
  readonly since: string;
  readonly termsVersion: string | null;
  readonly suspension: 'applied' | 'pending' | 'none';
}
