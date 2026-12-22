import type { Request } from 'express';

export interface Operator {
  readonly id: string | null;
}

export type OperatorRequest = Request & { operator: Operator };
