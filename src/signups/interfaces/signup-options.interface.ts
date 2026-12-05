import type { countrySettings } from '../../config/app-config';
import type { Plan } from '../../plans/interfaces/plan.interface';

/** What the form offers: offered plans, country settings, the current terms (R-612). */
export interface SignupOptions {
  readonly plans: Plan[];
  readonly countrySettings: ReturnType<typeof countrySettings>;
  readonly terms: { readonly version: string; readonly url: string };
}
