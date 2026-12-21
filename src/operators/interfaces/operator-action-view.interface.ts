import type { OperatorAction } from '../entities/operator-action.entity';

/** One thing an operator did, as its subject's history shows it. Names are Auth's: the console joins them. */
export interface OperatorActionView {
  readonly kind: OperatorAction['kind'];
  readonly detail: Record<string, unknown>;
  readonly actor: { readonly type: 'OPERATOR'; readonly id: string } | { readonly type: 'SERVER' };
  readonly occurredAt: string;
}
