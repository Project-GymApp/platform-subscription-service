export type Outcome = 'ok' | 'refused' | 'transient';

export interface Answer {
  readonly outcome: Outcome;
  readonly status: number;
  readonly body: Record<string, unknown>;
}
