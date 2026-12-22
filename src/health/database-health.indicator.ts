import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { Raw } from 'typeorm';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { SignUp } from '../signups/entities/sign-up.entity';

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
