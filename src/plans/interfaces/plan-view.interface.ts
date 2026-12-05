/** A plan of Virtue's catalog as the operator and the gyms see it (FR-009). */
export interface PlanView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly monthlyPrice: string;
  readonly yearlyPrice: string;
  readonly currency: string;
  readonly entitlements: Record<string, unknown>;
  readonly status: 'OFFERED' | 'WITHDRAWN';
}
