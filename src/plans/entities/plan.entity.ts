import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * `plans` (migration 002): Virtue's catalog, belonging to no gym. Prices stay
 * the driver's strings ("19.90"), as the API carries them.
 */
@Entity('plans')
export class Plan {
  @PrimaryColumn('uuid') id!: string;
  @Column('varchar', { length: 80 }) name!: string;
  @Column('varchar', { length: 80, unique: true }) nameKey!: string;
  @Column('text', { default: '' }) description!: string;
  @Column('numeric', { precision: 12, scale: 2 }) monthlyPrice!: string;
  @Column('numeric', { precision: 12, scale: 2 }) yearlyPrice!: string;
  @Column('char', { length: 3 }) currency!: string;
  @Column('jsonb', { default: {} }) entitlements!: Record<string, unknown>;
  @Column('varchar', { length: 10, default: 'OFFERED' }) status!: 'OFFERED' | 'WITHDRAWN';
  @Column('int', { default: 1 }) version!: number;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('timestamptz', { default: () => 'now()' }) updatedAt!: Date;
}
