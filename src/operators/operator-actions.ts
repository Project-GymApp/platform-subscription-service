import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type { Operator } from '../common/interfaces/operator.interface';
import { OperatorAction } from './entities/operator-action.entity';
import type { OperatorActionView } from './interfaces/operator-action-view.interface';

type Did = Pick<OperatorAction, 'subjectType' | 'subjectId' | 'kind'> & { detail?: Record<string, unknown> };

/** Written in the change's own transaction: a change without its record, or a record without its change, cannot be. */
export async function recordAction(em: EntityManager, operator: Operator, { detail = {}, ...did }: Did): Promise<void> {
  await em.insert(OperatorAction, { id: randomUUID(), ...did, detail: detail as never, operatorId: operator.id, occurredAt: new Date() });
}

/** What was done to one plan or sign-up, newest first. */
export async function actionsOn(em: EntityManager, subjectId: string): Promise<OperatorActionView[]> {
  const rows = await em.find(OperatorAction, { where: { subjectId }, order: { occurredAt: 'DESC', id: 'DESC' } });
  return rows.map(({ kind, detail, operatorId, occurredAt }) => ({
    kind,
    detail,
    actor: operatorId ? { type: 'OPERATOR', id: operatorId } : { type: 'SERVER' },
    occurredAt: occurredAt.toISOString(),
  }));
}
