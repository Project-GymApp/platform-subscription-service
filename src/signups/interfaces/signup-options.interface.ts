import type { countrySettings } from '../../config/app-config';
import type { PlanView } from '../../plans/interfaces/plan-view.interface';

/** What the form offers: offered plans, country settings, the current terms (R-612). */
export interface SignupOptions {
  readonly plans: PlanView[];
  readonly countrySettings: ReturnType<typeof countrySettings>;
  readonly terms: { readonly version: string; readonly url: string };
}
