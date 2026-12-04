import { IsBoolean, IsIn, IsOptional, IsUUID } from 'class-validator';

export class ChangePlanDto {
  @IsUUID() planId!: string;
  @IsIn(['MONTHLY', 'YEARLY']) period!: 'MONTHLY' | 'YEARLY';
}

export class CancelDto {
  @IsBoolean() confirm!: boolean;
}

export class AttachDto extends ChangePlanDto {}

export class RestoreDto {
  @IsOptional() @IsUUID() planId?: string;
  @IsOptional() @IsIn(['MONTHLY', 'YEARLY']) period?: 'MONTHLY' | 'YEARLY';
}
