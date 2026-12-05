import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * `outbox` (migration 005): an event (`payload`) or a delivery request sealed
 * at rest (`payload_encrypted`, `iv`, `auth_tag`, set to NULL once published).
 */
@Entity('outbox')
export class Outbox {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid', { nullable: true }) tenantId!: string | null;
  @Column('varchar', { length: 8 }) kind!: 'EVENT' | 'DELIVERY';
  @Column('varchar', { length: 100 }) routingKey!: string;
  @Column('jsonb', { nullable: true }) payload!: object | null;
  @Column('bytea', { nullable: true }) payloadEncrypted!: Buffer | null;
  @Column('bytea', { nullable: true }) iv!: Buffer | null;
  @Column('bytea', { nullable: true }) authTag!: Buffer | null;
  @Column('timestamptz', { nullable: true }) expiresAt!: Date | null;
  @Column('timestamptz') occurredAt!: Date;
  @Column('timestamptz', { nullable: true }) publishedAt!: Date | null;
  @Column('int', { default: 0 }) attempts!: number;
}
