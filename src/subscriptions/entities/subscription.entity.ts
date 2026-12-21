import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `subscriptions` (migration 003): one per gym; `tenant_id` unique. */
@Entity('subscriptions')
export class Subscription {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid', { unique: true }) tenantId!: string;
  @Column('uuid') planId!: string;
  @Column('varchar', { length: 7 }) period!: 'MONTHLY' | 'YEARLY';
  @Column('varchar', { length: 9 }) state!: 'ACTIVE' | 'CANCELLED';
  @Column('timestamptz') startedAt!: Date;
  @Column('varchar', { length: 40, nullable: true }) termsVersion!: string | null;
  @Column('timestamptz', { nullable: true }) termsAcceptedAt!: Date | null;
  @Column('varchar', { length: 7, default: 'LIFTED' }) gymSuspension!: 'APPLIED' | 'LIFTED';
  /** Moves with plan, period and state; not with `gymSuspension`. */
  @Column('int', { default: 1 }) version!: number;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('timestamptz', { default: () => 'now()' }) updatedAt!: Date;
}
