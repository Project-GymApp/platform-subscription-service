import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `sign_up_messages` (migration 006): one for each confirmation requested. What the limits count. */
@Entity('sign_up_messages')
export class SignUpMessage {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') signUpId!: string;
  @Column('char', { length: 64 }) sourceHash!: string;
  @Column('char', { length: 64 }) emailHash!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
}
