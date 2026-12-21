import { Type } from 'class-transformer';
import { IsIn, IsString, IsUUID, Length, Matches, ValidateNested } from 'class-validator';
import { Trim } from '../../common/validators/trim';
import { OwnerDto } from './owner.dto';

/** A gym's short code: 3-40 letters, digits and inner hyphens. */
export const SLUG = /^[a-zA-Z0-9][a-zA-Z0-9-]{1,38}[a-zA-Z0-9]$/;

export class SignupDto {
  @Trim() @IsString() @Length(1, 120) gymName!: string;
  @Trim() @Matches(SLUG) slug!: string;
  @Matches(/^[A-Z]{3}$/) currency!: string;
  @IsString() @Length(1, 64) timezone!: string;
  @ValidateNested() @Type(() => OwnerDto) owner!: OwnerDto;
  @IsUUID() planId!: string;
  @IsIn(['MONTHLY', 'YEARLY']) period!: 'MONTHLY' | 'YEARLY';
  @IsString() @Length(1, 40) termsVersion!: string;
  @IsString() @Length(1, 40) privacyVersion!: string;
}
