import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsUUID } from 'class-validator';

/** `tenantIds=a,b,…`: the gyms of one page of the console, 1 to 50. */
export class ListSubscriptionsDto {
  // An empty value splits to [''], which is no id.
  @Transform(({ value }) => (typeof value === 'string' ? value.split(',') : value) as unknown)
  @ArrayMaxSize(50)
  @IsUUID(undefined, { each: true })
  tenantIds!: string[];
}
