import { IsEmail, IsString, Length } from 'class-validator';
import { Trim } from '../../common/validators/trim';

export class OwnerDto {
  @Trim() @IsString() @Length(1, 80) firstName!: string;
  @Trim() @IsString() @Length(1, 80) lastName!: string;
  @Trim() @IsEmail() @Length(3, 254) email!: string;
  @Trim() @IsString() @Length(1, 10) documentType!: string;
  @Trim() @IsString() @Length(1, 40) documentNumber!: string;
}
