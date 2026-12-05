import { type DynamicModule, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Peers } from './clients/peers';
import { ServiceTokenClient } from './clients/service-token.client';
import { loadConfig } from './config/app-config';
import { DatabaseModule } from './database/database.module';
import { MessagingModule } from './messaging/messaging.module';
import { ObservabilityModule } from './observability/observability.module';
import { PlansService } from './plans/plans.service';
import { Limits } from './ratelimit/limits';
import { Keys } from './security/keys.service';
import { SignupsService } from './signups/signups.service';
import { SignupSweeper } from './signups/signup.sweeper';
import { SignupWorker } from './signups/signup.worker';
import { Reconciler } from './subscriptions/subscription.reconciler';
import { ReconcilerLifecycle } from './subscriptions/reconciler.lifecycle';
import { SubscriptionsService } from './subscriptions/subscriptions.service';

const PROVIDERS = [
  Keys,
  ServiceTokenClient,
  Peers,
  PlansService,
  SubscriptionsService,
  Reconciler,
  Limits,
  SignupsService,
  SignupWorker,
  SignupSweeper,
  ReconcilerLifecycle,
];

/**
 * Everything the three listeners share, built once: configuration, the pool,
 * the broker and relay, the sign-up worker, the reconciler and the sweeper.
 */
@Module({})
export class CoreModule {
  static forRoot(env: NodeJS.ProcessEnv = process.env, extra: DynamicModule['imports'] = []): DynamicModule {
    return {
      module: CoreModule,
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, skipProcessEnv: true, load: [() => ({ ...loadConfig(env) })] }),
        ObservabilityModule,
        DatabaseModule,
        MessagingModule,
        ...extra,
      ],
      providers: PROVIDERS,
    };
  }
}
