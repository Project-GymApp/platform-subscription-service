import { IsString, Matches } from 'class-validator';

export class ConfirmSignupDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{20,128}$/) token!: string;
}
