import type { PlanView } from './plan-view.interface';

export interface OperatorPlanView extends PlanView {
  readonly version: number;
  readonly gyms: number;
  readonly updatedAt: string;
}
