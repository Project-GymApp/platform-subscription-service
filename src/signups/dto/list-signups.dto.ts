import { Type } from 'class-transformer';
import { IsBooleanString, IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class ListSignupsDto {
  @IsOptional() @IsIn(['PENDING', 'SETTING_UP', 'DONE', 'FAILED', 'LAPSED']) state?: string;
  @IsOptional() @IsBooleanString() stuck?: string;
  @IsOptional() @IsBooleanString() attention?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsString() cursor?: string;
}
