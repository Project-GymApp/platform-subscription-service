import { IsString } from 'class-validator';

/** Organization's answer to C27. */
export class CreatedGymDto {
  @IsString() tenantId!: string;
}
