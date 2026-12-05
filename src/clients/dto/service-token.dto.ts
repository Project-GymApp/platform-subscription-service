import { IsNumber, IsString } from 'class-validator';

/** Auth's token answer; the snake_case names are OAuth's. */
export class ServiceTokenDto {
  @IsString() access_token!: string;
  @IsNumber() expires_in!: number;
}
