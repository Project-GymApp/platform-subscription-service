import { Controller, Get, Header, Injectable } from '@nestjs/common';
import { HealthCheck, HealthCheckService, HealthIndicatorService, type HealthCheckResult } from '@nestjs/terminus';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { asPlatform } from '../database/db';
import { Metrics } from '../observability/metrics';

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
  ) {}

  async isHealthy(key: string) {
    const check = this.indicator.check(key);
    try {
      const { rows } = await asPlatform((tx) =>
        tx.query<{ stuck: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM sign_ups
                           WHERE state = 'SETTING_UP' AND updated_at < now() - make_interval(mins => $1)) AS stuck`,
          [this.config.get('STUCK_AFTER_MINUTES', { infer: true })],
        ),
      );
      return rows[0].stuck ? check.down() : check.up();
    } catch {
      return check.down();
    }
  }
}

@Controller()
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly database: DatabaseHealthIndicator,
    private readonly metrics: Metrics,
  ) {}

  @Get('health/live')
  @HealthCheck()
  live(): Promise<HealthCheckResult> {
    return this.health.check([]);
  }

  @Get('health/ready')
  @HealthCheck()
  ready(): Promise<HealthCheckResult> {
    return this.health.check([() => this.database.isHealthy('database')]);
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4')
  scrape(): Promise<string> {
    return this.metrics.scrape();
  }
}
