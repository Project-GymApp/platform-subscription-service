import { type DynamicModule, type INestApplication, type INestApplicationContext, Module, type Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ApiErrorFilter } from './common/filters/api-error.filter';
import { validationPipe } from './common/pipes/validation.pipe';
import type { AppConfig } from './config/app-config';
import { CoreModule } from './core.module';
import { SharedModule } from './shared.module';
import type { Listeners } from './common/interfaces/listeners.interface';
import { HealthModule } from './health/health.module';
import { correlationMiddleware } from './observability/correlation';
import { OperatorPlansModule } from './plans/operator-plans.module';
import { OperatorSignupsModule } from './signups/signups-operator.module';
import { PublicSignupModule } from './signups/signups-public.module';
import { OperatorSubscriptionModule } from './subscriptions/subscriptions-operator.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';

/**
 * Three listeners over the one core:
 *
 * - 8089  `/public/v1` (sign-up, no session), `/api/v1/subscription` (staff),
 *         `/internal/v1` (service token)
 * - 8189  health and metrics
 * - 9089  `/operator/v1` (a console operator's token or the server's credential)
 */
export const API_MODULES: Type[] = [PublicSignupModule, SubscriptionsModule];
export const OPERATOR_MODULES: Type[] = [OperatorPlansModule, OperatorSubscriptionModule, OperatorSignupsModule];
export const MANAGEMENT_MODULES: Type[] = [HealthModule];

/** Builds the core and runs its bootstrap hooks. Rejects before any port opens on bad configuration. */
export function createCore(env: NodeJS.ProcessEnv = process.env): Promise<INestApplicationContext> {
  // abortOnError: false, or Nest calls process.abort() instead of rejecting.
  return NestFactory.createApplicationContext(CoreModule.forRoot(env), { logger: false, abortOnError: false });
}

@Module({})
class ListenerModule {}

/** Opens the three listeners over `core`. Port 0 picks a free port, for tests. */
export async function serve(core: INestApplicationContext, ports?: { application: number; operator: number; management: number }): Promise<Listeners> {
  const config = core.get<ConfigService<AppConfig, true>>(ConfigService);
  const p = ports ?? {
    application: config.get('APP_PORT', { infer: true }),
    operator: config.get('OPERATOR_PORT', { infer: true }),
    management: config.get('MANAGEMENT_PORT', { infer: true }),
  };
  const open = async (modules: Type[], port: number, problemDetails: boolean): Promise<INestApplication> => {
    const root: DynamicModule = { module: ListenerModule, imports: [SharedModule.from(core), ...modules] };
    const app = await NestFactory.create<NestExpressApplication>(root, { logger: false, abortOnError: false });
    // The limits count each visitor, not the proxy in front of them; an address a caller writes itself is not believed.
    app.set('trust proxy', config.get('TRUSTED_PROXIES', { infer: true }));
    app.use(correlationMiddleware);
    app.useGlobalPipes(validationPipe());
    if (problemDetails) app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(port);
    return app;
  };
  return {
    application: await open(API_MODULES, p.application, true),
    operator: await open(OPERATOR_MODULES, p.operator, true),
    management: await open(MANAGEMENT_MODULES, p.management, false),
  };
}

/** Listeners first, then the core: worker, reconciler, relay, broker, pool. */
export async function shutdown(core: INestApplicationContext, listeners: Listeners): Promise<void> {
  for (const app of Object.values(listeners)) await app.close();
  await core.close();
}
