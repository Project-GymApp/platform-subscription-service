import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `operator_actions` (migration 006): what an operator did to a plan or a sign-up. Never updated. */
@Entity('operator_actions')
export class OperatorAction {
  @PrimaryColumn('uuid') id!: string;
  @Column('varchar', { length: 8 }) subjectType!: 'PLAN' | 'SIGN_UP';
  @Column('uuid') subjectId!: string;
  @Column('varchar', { length: 10 }) kind!: 'CREATED' | 'EDITED' | 'WITHDRAWN' | 'OFFERED' | 'RESUMED';
  /** EDITED: the changed fields before and after. RESUMED: the step and the reason. Never the owner's data. */
  @Column('jsonb', { default: {} }) detail!: Record<string, unknown>;
  /** Auth's id of the operator; null when it was done from the server. */
  @Column('uuid', { nullable: true }) operatorId!: string | null;
  @Column('timestamptz') occurredAt!: Date;
}
