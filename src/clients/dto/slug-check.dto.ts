import { IsBoolean } from 'class-validator';

/** Organization's answer to C30. */
export class SlugCheckDto {
  @IsBoolean() usable!: boolean;
}
