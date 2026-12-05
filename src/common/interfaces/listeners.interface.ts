import type { INestApplication } from '@nestjs/common';

/** The three listeners over one core. */
export interface Listeners {
  readonly application: INestApplication;
  readonly operator: INestApplication;
  readonly management: INestApplication;
}
