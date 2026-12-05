export type Period = 'MONTHLY' | 'YEARLY';
export type State = 'ACTIVE' | 'CANCELLED';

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
