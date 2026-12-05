export type Outcome = 'ok' | 'refused' | 'transient';

/** A peer's answer, classified (clients/http.ts). */
export interface Answer {
  readonly outcome: Outcome;
  readonly status: number;
  readonly body: Record<string, unknown>;
}
