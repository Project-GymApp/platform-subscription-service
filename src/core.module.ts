import { type DynamicModule, Injectable, type INestApplicationContext, Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Peers } from './clients/peers';
import { ServiceTokenClient } from './clients/service-token.client';
import { loadConfig, type AppConfig } from './config/app-config';
import { DatabaseModule } from './database/database.module';
import { MessagingModule } from './messaging/messaging.module';
import { Metrics } from './observability/metrics';
import { ObservabilityModule } from './observability/observability.module';
import { PlansService } from './plans/plans';
import { Limits } from './ratelimit/limits';
import { Keys } from './security/keys';
import { SignupsService } from './signups/signups';
import { SignupSweeper } from './signups/sweeper';
import { SignupWorker } from './signups/worker';
import { Reconciler } from './subscriptions/reconciler';
import { SubscriptionsService } from './subscriptions/subscriptions';

/** Starts the reconciler with the process and stops it before the pool closes. */
@Injectable()
class ReconcilerLifecycle implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    private readonly reconciler: Reconciler,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  onApplicationBootstrap(): void {
    this.reconciler.start(this.config.get('RECONCILE_INTERVAL_MS', { infer: true }));
  }

  onModuleDestroy(): void {
    this.reconciler.stop();
  }
}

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
