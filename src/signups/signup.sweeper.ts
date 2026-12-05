import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { asSystem } from '../database/db';
import { Logger, errorCode } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { LAPSE } from './signups.service';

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

  constructor(private readonly metrics: Metrics) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.sweep(), EVERY_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  async sweep(): Promise<number> {
    try {
      const { rowCount } = await asSystem((tx) => tx.query(`${LAPSE} WHERE state = 'PENDING' AND expires_at <= now()`));
      for (let i = 0; i < (rowCount ?? 0); i++) this.metrics.signUp('LAPSED');
      return rowCount ?? 0;
    } catch (err) {
      this.log.warn('lapse pass failed', { detail: errorCode(err) });
      return 0;
    }
  }
}
