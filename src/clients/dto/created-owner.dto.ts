import { IsString } from 'class-validator';

export class CreatedOwnerDto {
  @IsString() staffId!: string;
}
