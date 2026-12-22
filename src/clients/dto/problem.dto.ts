import { IsOptional, IsString } from 'class-validator';

export class ProblemDto {
  @IsOptional() @IsString() type?: string;
}
