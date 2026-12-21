import type { Request } from 'express';

/** Who acts for Virtue: a person signed in to the console, or null when it is done from the server. */
export interface Operator {
  readonly id: string | null;
}

export type OperatorRequest = Request & { operator: Operator };
