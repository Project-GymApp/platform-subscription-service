import { IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { Trim } from '../../common/validators/trim';

/** A price as the contracts carry it: up to ten digits and two decimals, as a string. */
export const PRICE = /^\d{1,10}(\.\d{1,2})?$/;

export class CreatePlanDto {
  @Trim() @IsString() @Length(1, 80) name!: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @Matches(PRICE) monthlyPrice!: string;
  @Matches(PRICE) yearlyPrice!: string;
  @Matches(/^[A-Z]{3}$/) currency!: string;
}
