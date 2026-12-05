import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { Raw } from 'typeorm';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { SignUp } from '../signups/entities/sign-up.entity';

/**
 * Ready when this service's own database answers and no sign-up has sat in
 * SETTING_UP for more than STUCK_AFTER_MINUTES (research R-608): a stuck
 * worker shows here. Peers are not part of readiness - with them down,
 * sign-ups wait and resume. A failure carries no detail.
 */
@Injectable()
export class DatabaseHealthIndicator {
  constructor(
    private readonly indicator: HealthIndicatorService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly transaction: TenantTransaction,
  ) {}

  async isHealthy(key: string) {
    const check = this.indicator.check(key);
    try {
      const mins = this.config.get('STUCK_AFTER_MINUTES', { infer: true });
      const stuck = await this.transaction.platform((em) =>
        em.existsBy(SignUp, { state: 'SETTING_UP', updatedAt: Raw((at) => `${at} < now() - make_interval(mins => :mins)`, { mins }) }),
      );
      return stuck ? check.down() : check.up();
    } catch {
      return check.down();
    }
  }
}
