import type { PlanView } from './plan-view.interface';

/** A plan as the console works on it. */
export interface OperatorPlanView extends PlanView {
  readonly version: number;
  /** Gyms whose active subscription is on it. */
  readonly gyms: number;
  readonly updatedAt: string;
}
