import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsUUID } from 'class-validator';

export class ListSubscriptionsDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.split(',') : value) as unknown)
  @ArrayMaxSize(50)
  @IsUUID(undefined, { each: true })
  tenantIds!: string[];
}
