/** One country a gym may sign up from: its currency, time zone and label. */
export interface CountrySetting {
  readonly currency: string;
  readonly timezone: string;
  readonly label: string;
}
