import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * `sign_ups` (migration 004): a gym joining before it exists, belonging to no
 * gym. The owner's fields are set to NULL once it lapses or is done.
 */
@Entity('sign_ups')
export class SignUp {
  @PrimaryColumn('uuid') id!: string;
  @Column('varchar', { length: 10 }) state!: 'PENDING' | 'SETTING_UP' | 'DONE' | 'FAILED' | 'LAPSED';
  @Column('varchar', { length: 16, default: 'NONE' }) step!: 'NONE' | 'TENANT_CREATED' | 'OWNER_CREATED' | 'ACCESS_CREATED' | 'SUBSCRIBED' | 'DONE';
  @Column('varchar', { length: 40 }) slug!: string;
  @Column('varchar', { length: 40 }) slugKey!: string;
  @Column('varchar', { length: 120 }) gymName!: string;
  @Column('char', { length: 3 }) currency!: string;
  @Column('varchar', { length: 64 }) timezone!: string;
  @Column('varchar', { length: 80, nullable: true }) ownerFirstName!: string | null;
  @Column('varchar', { length: 80, nullable: true }) ownerLastName!: string | null;
  @Column('varchar', { length: 254, nullable: true }) ownerEmail!: string | null;
  @Column('varchar', { length: 10, nullable: true }) ownerDocumentType!: string | null;
  @Column('varchar', { length: 40, nullable: true }) ownerDocumentNumber!: string | null;
  @Column('uuid') planId!: string;
  @Column('varchar', { length: 7 }) period!: 'MONTHLY' | 'YEARLY';
  @Column('varchar', { length: 40 }) termsVersion!: string;
  @Column('timestamptz') termsAcceptedAt!: Date;
  @Column('varchar', { length: 40, nullable: true }) privacyVersion!: string | null;
  @Column('char', { length: 64, unique: true }) confirmationHash!: string;
  /** Of the secret that lets the page that signed up correct the email; null on rows of before 015 and once lapsed. */
  @Column('char', { length: 64, unique: true, nullable: true }) correctionHash!: string | null;
  @Column('timestamptz') expiresAt!: Date;
  @Column('timestamptz', { nullable: true }) confirmedAt!: Date | null;
  @Column('uuid', { nullable: true }) tenantId!: string | null;
  @Column('uuid', { nullable: true }) staffId!: string | null;
  @Column('varchar', { length: 20, nullable: true }) failureReason!: 'SLUG_TAKEN' | 'INVALID_SETTINGS' | 'REFUSED' | null;
  @Column('timestamptz', { nullable: true }) nextAttemptAt!: Date | null;
  @Column('int', { default: 0 }) attempts!: number;
  @Column('char', { length: 64 }) sourceHash!: string;
  @Column('char', { length: 64 }) emailHash!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('timestamptz', { default: () => 'now()' }) updatedAt!: Date;
}
