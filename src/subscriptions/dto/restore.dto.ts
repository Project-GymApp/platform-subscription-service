import { IsIn, IsOptional, IsUUID } from 'class-validator';

export class RestoreDto {
  @IsOptional() @IsUUID() planId?: string;
  @IsOptional() @IsIn(['MONTHLY', 'YEARLY']) period?: 'MONTHLY' | 'YEARLY';
}
