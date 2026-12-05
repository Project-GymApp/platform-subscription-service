import { Body, Controller, Get, HttpCode, Module, Post, Put, Req } from '@nestjs/common';
import { ApiError } from '../common/errors/api-error';
import { PlansService } from '../plans/plans.service';
import type { AuthenticatedRequest } from '../common/interfaces/session.interface';
import { RequiresPermission } from '../common/decorators/requires-permission.decorator';
import { SUBSCRIPTION_MANAGE, SUBSCRIPTION_READ } from '../security/permissions';
import { CancelDto, ChangePlanDto } from './dto';
import { Reconciler } from './reconciler';
import { SubscriptionsService } from './subscriptions';
import { publicPlan, requirePlan, viewOf } from './view';

/**
 * A gym's own subscription (contracts/staff-api.md). The gym is the session's
 * and nothing else: no path, query or body names one (FR-021), so another gym's
 * subscription is unreachable. `404` for a gym with none.
 */
@Controller('api/v1/subscription')
export class StaffSubscriptionController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly plans: PlansService,
    private readonly reconciler: Reconciler,
  ) {}

  @Get()
  @RequiresPermission(SUBSCRIPTION_READ)
  async read(@Req() req: AuthenticatedRequest) {
    const sub = await this.subscriptions.get(req.auth.tenantId);
    if (!sub) throw ApiError.notFound();
    const [plan, offered] = await Promise.all([this.plans.get(sub.planId), this.plans.offered()]);
    const held = requirePlan(plan);
    const list = offered.some((p) => p.id === held.id) ? offered : [held, ...offered];
    return { ...viewOf(sub, held), offeredPlans: list.map((p) => publicPlan(p, held.id)) };
  }

  @Put('plan')
  @RequiresPermission(SUBSCRIPTION_MANAGE)
  async change(@Req() req: AuthenticatedRequest, @Body() dto: ChangePlanDto) {
    const sub = await this.subscriptions.change(req.auth.tenantId, dto.planId, dto.period, { type: 'STAFF', staffId: req.auth.staffId });
    return viewOf(sub, requirePlan(await this.plans.get(sub.planId)));
  }

  @Post('cancel')
  @HttpCode(200)
  @RequiresPermission(SUBSCRIPTION_MANAGE)
  async cancel(@Req() req: AuthenticatedRequest, @Body() dto: CancelDto) {
    if (dto.confirm !== true) throw ApiError.unprocessable('confirmation-required', 'Cancelling must be confirmed');
    await this.subscriptions.cancel(req.auth.tenantId, { type: 'STAFF', staffId: req.auth.staffId });
    // Tell Organization now; if it is down the reconciler finishes (R-607) and this says "pending".
    const sub = (await this.reconciler.reconcileGym(req.auth.tenantId))!;
    return viewOf(sub, requirePlan(await this.plans.get(sub.planId)));
  }
}

@Module({ controllers: [StaffSubscriptionController] })
export class StaffSubscriptionModule {}
