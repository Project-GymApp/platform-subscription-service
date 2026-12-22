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

export const API_MODULES: Type[] = [PublicSignupModule, SubscriptionsModule];
export const OPERATOR_MODULES: Type[] = [OperatorPlansModule, OperatorSubscriptionModule, OperatorSignupsModule];
export const MANAGEMENT_MODULES: Type[] = [HealthModule];

export function createCore(env: NodeJS.ProcessEnv = process.env): Promise<INestApplicationContext> {
  return NestFactory.createApplicationContext(CoreModule.forRoot(env), { logger: false, abortOnError: false });
}

@Module({})
class ListenerModule {}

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

export async function shutdown(core: INestApplicationContext, listeners: Listeners): Promise<void> {
  for (const app of Object.values(listeners)) await app.close();
  await core.close();
}
