import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('operator_actions')
export class OperatorAction {
  @PrimaryColumn('uuid') id!: string;
  @Column('varchar', { length: 8 }) subjectType!: 'PLAN' | 'SIGN_UP';
  @Column('uuid') subjectId!: string;
  @Column('varchar', { length: 10 }) kind!: 'CREATED' | 'EDITED' | 'WITHDRAWN' | 'OFFERED' | 'RESUMED';
  @Column('jsonb', { default: {} }) detail!: Record<string, unknown>;
  @Column('uuid', { nullable: true }) operatorId!: string | null;
  @Column('timestamptz') occurredAt!: Date;
}
