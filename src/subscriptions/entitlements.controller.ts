import { Controller, Get, Module, Param, ParseUUIDPipe } from '@nestjs/common';
import { PlansService } from '../plans/plans.service';
import { RequiresScope } from '../common/decorators/requires-scope.decorator';
import { SubscriptionsService } from './subscriptions';

/**
 * 001 C10 - what a gym's subscription says, for services that gate a write on a
 * limit (they fail closed on an error). `NONE` is a distinct, non-error answer
 * (FR-017, research R-615). The gym is the path's: the service token names none.
 */
@Controller('internal/v1/tenants/:tenantId/entitlements')
export class EntitlementsController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly plans: PlansService,
  ) {}

  @Get()
  @RequiresScope('subscription:entitlements')
  async get(@Param('tenantId', new ParseUUIDPipe()) tenantId: string) {
    const sub = await this.subscriptions.get(tenantId);
    if (!sub) return { subscriptionStatus: 'NONE', planName: null, entitlements: {} };
    const plan = await this.plans.get(sub.planId);
    return { subscriptionStatus: sub.state, planName: plan?.name ?? null, entitlements: plan?.entitlements ?? {} };
  }
}

@Module({ controllers: [EntitlementsController] })
export class EntitlementsModule {}
