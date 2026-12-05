import { Type } from 'class-transformer';
import { IsObject, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PRICE } from './create-plan.dto';

/** The name is the plan's identity and is not patched (contracts/operator-api.md). */
export class PatchPlanDto {
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @Matches(PRICE) monthlyPrice?: string;
  @IsOptional() @Matches(PRICE) yearlyPrice?: string;
  @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
  @IsOptional() @IsObject() @Type(() => Object) entitlements?: Record<string, unknown>;
}
