import { type DynamicModule, type INestApplication, type INestApplicationContext, Module, type Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { ErrorFilter } from './common/error.filter';
import { validationPipe } from './common/validation';
import type { AppConfig } from './config/app-config';
import { CoreModule, SharedModule } from './core.module';
import { HealthModule } from './health/health.module';
import { correlationMiddleware } from './observability/correlation';
import { OperatorPlansModule } from './plans/operator-plans.controller';
import { OperatorSignupsModule } from './signups/operator.controller';
import { PublicSignupModule } from './signups/public.controller';
import { EntitlementsModule } from './subscriptions/entitlements.controller';
import { OperatorSubscriptionModule } from './subscriptions/operator.controller';
import { StaffSubscriptionModule } from './subscriptions/staff.controller';

/**
 * Three listeners over the one core:
 *
 * - 8089  `/public/v1` (sign-up, no session), `/api/v1/subscription` (staff),
 *         `/internal/v1` (service token: C10)
 * - 8189  health and metrics
 * - 9089  `/operator/v1` (static credential; refuses any Authorization header)
 */
export const API_MODULES: Type[] = [PublicSignupModule, StaffSubscriptionModule, EntitlementsModule];
export const OPERATOR_MODULES: Type[] = [OperatorPlansModule, OperatorSubscriptionModule, OperatorSignupsModule];
export const MANAGEMENT_MODULES: Type[] = [HealthModule];

/** Builds the core and runs its bootstrap hooks. Rejects before any port opens on bad configuration. */
export function createCore(env: NodeJS.ProcessEnv = process.env): Promise<INestApplicationContext> {
  // abortOnError: false, or Nest calls process.abort() instead of rejecting.
  return NestFactory.createApplicationContext(CoreModule.forRoot(env), { logger: false, abortOnError: false });
}

export interface Listeners {
  readonly application: INestApplication;
  readonly operator: INestApplication;
  readonly management: INestApplication;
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
    const app = await NestFactory.create(root, { logger: false, abortOnError: false });
    app.use(correlationMiddleware);
    app.useGlobalPipes(validationPipe());
    if (problemDetails) app.useGlobalFilters(new ErrorFilter());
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
