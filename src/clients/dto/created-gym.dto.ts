import { IsString } from 'class-validator';

export class CreatedGymDto {
  @IsString() tenantId!: string;
}
