import { type DynamicModule, type INestApplicationContext, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Peers } from './clients/peers';
import { Metrics } from './observability/metrics';
import { PlansService } from './plans/plans.service';
import { Limits } from './ratelimit/limits';
import { Keys } from './security/keys.service';
import { SignupsService } from './signups/signups.service';
import { SignupWorker } from './signups/signup.worker';
import { Reconciler } from './subscriptions/subscription.reconciler';
import { SubscriptionsService } from './subscriptions/subscriptions.service';

/** What feature modules may inject from the core. */
const SHARED = [ConfigService, Metrics, Keys, Peers, PlansService, SubscriptionsService, Reconciler, Limits, SignupsService, SignupWorker];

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
