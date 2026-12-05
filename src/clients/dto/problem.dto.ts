import { IsOptional, IsString } from 'class-validator';

/** The one field read from a peer's refusal: its problem type, for the log. */
export class ProblemDto {
  @IsOptional() @IsString() type?: string;
}
