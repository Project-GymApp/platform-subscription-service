import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Res } from '@nestjs/common';
import type { Response } from 'express';
import { OrganizationClient } from '../clients/organization.client';
import { requireAnswer } from '../clients/http';
import { etag, ifMatch } from '../common/concurrency';
import { CurrentOperator } from '../common/decorators/current-operator.decorator';
import { OperatorOnly } from '../common/decorators/operator-only.decorator';
import { ApiError } from '../common/errors/api-error';
import type { Operator } from '../common/interfaces/operator.interface';
import { PlansService } from '../plans/plans.service';
import { AttachDto } from './dto/attach.dto';
import { ChangePlanDto } from './dto/change-plan.dto';
import { RestoreDto } from './dto/restore.dto';
import type { Subscription } from './entities/subscription.entity';
import type { Actor } from './interfaces/actor.interface';
import type { OperatorSubscriptionView } from './interfaces/operator-subscription-view.interface';
import type { SubscriptionChangeView } from './interfaces/subscription-change-view.interface';
import { Reconciler } from './subscription.reconciler';
import { SubscriptionsService } from './subscriptions.service';
import { operatorViewOf, requirePlan } from './subscriptions.mapper';

const TenantId = () => Param('tenantId', new ParseUUIDPipe());
const by = ({ id }: Operator): Actor => ({ type: 'OPERATOR', operatorId: id });

/**
 * Virtue's own changes to a gym's subscription:
 * attach one to a gym that has none, move any, restore a cancelled one. The gym
 * is named in the path; no gym is created by naming one - attach checks it
 * exists with Organization.
 */
@Controller('operator/v1/tenants/:tenantId/subscription')
@OperatorOnly()
export class OperatorSubscriptionController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly plans: PlansService,
    private readonly reconciler: Reconciler,
    private readonly organization: OrganizationClient,
  ) {}

  @Get()
  async read(@TenantId() tenantId: string, @Res({ passthrough: true }) res: Response): Promise<OperatorSubscriptionView> {
    const sub = await this.subscriptions.get(tenantId);
    if (!sub) throw ApiError.notFound();
    return this.tagged(res, sub);
  }

  /** Empty for a gym with no subscription. */
  @Get('changes')
  async changes(@TenantId() tenantId: string): Promise<{ items: SubscriptionChangeView[] }> {
    return { items: await this.subscriptions.changes(tenantId) };
  }

  @Post()
  async attach(@TenantId() tenantId: string, @Body() dto: AttachDto, @CurrentOperator() operator: Operator, @Res({ passthrough: true }) res: Response): Promise<OperatorSubscriptionView> {
    const existing = await this.subscriptions.get(tenantId);
    if (!existing) {
      // A typo must not create a subscription for nothing.
      const gym = requireAnswer(await this.organization.tenantStatus(tenantId));
      if (gym.outcome !== 'ok') throw ApiError.notFound();
    }
    const { subscription, created } = await this.subscriptions.activate(tenantId, dto.planId, dto.period, by(operator), { requireOffered: true });
    res.status(created ? 201 : 200);
    return this.tagged(res, subscription);
  }

  @Put('plan')
  async move(
    @TenantId() tenantId: string,
    @Body() dto: ChangePlanDto,
    @Headers('if-match') version: string | undefined,
    @CurrentOperator() operator: Operator,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperatorSubscriptionView> {
    return this.tagged(res, await this.subscriptions.change(tenantId, dto.planId, dto.period, by(operator), ifMatch(version)));
  }

  @Post('restore')
  @HttpCode(200)
  async restore(
    @TenantId() tenantId: string,
    @Body() dto: RestoreDto,
    @Headers('if-match') version: string | undefined,
    @CurrentOperator() operator: Operator,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperatorSubscriptionView> {
    await this.subscriptions.restore(tenantId, by(operator), ifMatch(version), dto.planId, dto.period);
    return this.tagged(res, (await this.reconciler.reconcileGym(tenantId))!);
  }

  private async tagged(res: Response, sub: Subscription): Promise<OperatorSubscriptionView> {
    res.setHeader('ETag', etag(sub.version));
    return operatorViewOf(sub, requirePlan(await this.plans.get(sub.planId)));
  }
}
