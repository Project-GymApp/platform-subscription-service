import { IsString } from 'class-validator';

/** People's answer to C31. */
export class CreatedOwnerDto {
  @IsString() staffId!: string;
}
