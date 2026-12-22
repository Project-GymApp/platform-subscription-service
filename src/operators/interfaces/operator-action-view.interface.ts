import type { OperatorAction } from '../entities/operator-action.entity';

export interface OperatorActionView {
  readonly kind: OperatorAction['kind'];
  readonly detail: Record<string, unknown>;
  readonly actor: { readonly type: 'OPERATOR'; readonly id: string } | { readonly type: 'SERVER' };
  readonly occurredAt: string;
}
