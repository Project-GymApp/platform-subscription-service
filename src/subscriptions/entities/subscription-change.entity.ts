import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `subscription_changes` (migration 003): the history, written with each change and never updated. */
@Entity('subscription_changes')
export class SubscriptionChange {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') subscriptionId!: string;
  @Column('varchar', { length: 10 }) kind!: 'ACTIVATED' | 'CHANGED' | 'CANCELLED' | 'RESTORED';
  @Column('uuid', { nullable: true }) fromPlanId!: string | null;
  @Column('uuid', { nullable: true }) toPlanId!: string | null;
  @Column('varchar', { length: 7, nullable: true }) fromPeriod!: string | null;
  @Column('varchar', { length: 7, nullable: true }) toPeriod!: string | null;
  @Column('numeric', { precision: 12, scale: 2, nullable: true }) priceShown!: string | null;
  @Column('char', { length: 3, nullable: true }) currency!: string | null;
  @Column('varchar', { length: 8 }) actorType!: 'STAFF' | 'OPERATOR' | 'SIGNUP';
  @Column('uuid', { nullable: true }) actorStaffId!: string | null;
  /** Auth's id of the operator; null for anyone else, and when it was done from the server. */
  @Column('uuid', { nullable: true }) actorOperatorId!: string | null;
  @Column('timestamptz') occurredAt!: Date;
}
