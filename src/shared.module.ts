import { type DynamicModule, type INestApplicationContext, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrganizationClient } from './clients/organization.client';
import { TenantTransaction } from './database/tenant-transaction.service';
import { Metrics } from './observability/metrics';
import { PlansService } from './plans/plans.service';
import { RateLimitService } from './rate-limit/rate-limit.service';
import { Keys } from './security/keys.service';
import { SignupsService } from './signups/signups.service';
import { SignupWorker } from './signups/signup.worker';
import { Reconciler } from './subscriptions/subscription.reconciler';
import { SubscriptionsService } from './subscriptions/subscriptions.service';

/** What feature modules may inject from the core. */
const SHARED = [ConfigService, TenantTransaction, Metrics, Keys, OrganizationClient, PlansService, SubscriptionsService, Reconciler, RateLimitService, SignupsService, SignupWorker];

@Module({})
export class SharedModule {
  static from(core: INestApplicationContext): DynamicModule {
    return {
      module: SharedModule,
      global: true,
      providers: SHARED.map((token) => ({ provide: token, useValue: core.get(token, { strict: false }) })),
      exports: SHARED,
    };
  }
}
