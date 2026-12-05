import { IsIn, IsUUID } from 'class-validator';

export class ChangePlanDto {
  @IsUUID() planId!: string;
  @IsIn(['MONTHLY', 'YEARLY']) period!: 'MONTHLY' | 'YEARLY';
}
