import { IsBoolean } from 'class-validator';

export class SlugCheckDto {
  @IsBoolean() usable!: boolean;
}
