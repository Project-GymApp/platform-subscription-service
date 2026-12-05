import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Raw } from 'typeorm';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { Logger, errorCode } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { SignUp } from './entities/sign-up.entity';
import { LAPSED } from './signups.service';

/**
 * Lapses sign-ups never confirmed within their 24 hours (FR-003), every minute.
 * The short code is released by the state change (the hold index covers only
 * PENDING and SETTING_UP) and the owner's personal data is dropped with it
 * (research R-613). A confirmed sign-up never lapses.
 */
const EVERY_MS = 60_000;

@Injectable()
export class SignupSweeper implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private readonly log = new Logger('signup-sweeper');

  constructor(
    private readonly metrics: Metrics,
    private readonly transaction: TenantTransaction,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.sweep(), EVERY_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  async sweep(): Promise<number> {
    try {
      const { affected } = await this.transaction.system((em) =>
        em.update(SignUp, { state: 'PENDING', expiresAt: Raw((at) => `${at} <= now()`) }, LAPSED),
      );
      const rowCount = affected ?? 0;
      for (let i = 0; i < rowCount; i++) this.metrics.signUp('LAPSED');
      return rowCount;
    } catch (err) {
      this.log.warn('lapse pass failed', { detail: errorCode(err) });
      return 0;
    }
  }
}
