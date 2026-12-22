import type { countrySettings } from '../../config/app-config';
import type { PlanView } from '../../plans/interfaces/plan-view.interface';

export interface SignupOptions {
  readonly plans: PlanView[];
  readonly countrySettings: ReturnType<typeof countrySettings>;
  readonly terms: { readonly version: string; readonly url: string };
  readonly privacy: { readonly version: string; readonly url: string };
}
