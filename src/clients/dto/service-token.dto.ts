import { IsNumber, IsString } from 'class-validator';

/** Auth's token answer (001 C21); the names are OAuth's. */
export class ServiceTokenDto {
  @IsString() access_token!: string;
  @IsNumber() expires_in!: number;
}
