import { IsEmail, IsOptional, IsString, Length, Matches } from 'class-validator';
import { Trim } from '../../common/validators/trim';

export class CorrectSignupDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{20,128}$/) correction!: string;
  @IsOptional() @Trim() @IsEmail() @Length(3, 254) email?: string;
}
