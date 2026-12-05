import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Res } from '@nestjs/common';
import type { Response } from 'express';
import { OrganizationClient } from '../clients/organization.client';
import { requireAnswer } from '../clients/http';
import { ApiError } from '../common/errors/api-error';
import { PlansService } from '../plans/plans.service';
import { OperatorOnly } from '../common/decorators/operator-only.decorator';
import { AttachDto } from './dto/attach.dto';
import { ChangePlanDto } from './dto/change-plan.dto';
import { RestoreDto } from './dto/restore.dto';
import { Reconciler } from './subscription.reconciler';
import { SubscriptionsService } from './subscriptions.service';
import { requirePlan, viewOf } from './subscriptions.mapper';

/**
 * Virtue's own changes to a gym's subscription (contracts/operator-api.md):
 * attach one to a gym that has none, move any, restore a cancelled one. The gym
 * is named in the path; no gym is created by naming one - attach checks it
 * exists with Organization (C7).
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
  async read(@Param('tenantId', new ParseUUIDPipe()) tenantId: string) {
    const sub = await this.subscriptions.get(tenantId);
    if (!sub) throw ApiError.notFound();
    return viewOf(sub, requirePlan(await this.plans.get(sub.planId)));
  }

  @Post()
  async attach(@Param('tenantId', new ParseUUIDPipe()) tenantId: string, @Body() dto: AttachDto, @Res({ passthrough: true }) res: Response) {
    const existing = await this.subscriptions.get(tenantId);
    if (!existing) {
      // A typo must not create a subscription for nothing (R-618).
      const gym = requireAnswer(await this.organization.tenantStatus(tenantId));
      if (gym.outcome !== 'ok') throw ApiError.notFound();
    }
    const { subscription, created } = await this.subscriptions.activate(tenantId, dto.planId, dto.period, { type: 'OPERATOR' }, { requireOffered: true });
    res.status(created ? 201 : 200);
    return viewOf(subscription, requirePlan(await this.plans.get(subscription.planId)));
  }

  @Put('plan')
  async move(@Param('tenantId', new ParseUUIDPipe()) tenantId: string, @Body() dto: ChangePlanDto) {
    const sub = await this.subscriptions.change(tenantId, dto.planId, dto.period, { type: 'OPERATOR' });
    return viewOf(sub, requirePlan(await this.plans.get(sub.planId)));
  }

  @Post('restore')
  @HttpCode(200)
  async restore(@Param('tenantId', new ParseUUIDPipe()) tenantId: string, @Body() dto: RestoreDto) {
    await this.subscriptions.restore(tenantId, { type: 'OPERATOR' }, dto.planId, dto.period);
    const sub = (await this.reconciler.reconcileGym(tenantId))!;
    return viewOf(sub, requirePlan(await this.plans.get(sub.planId)));
  }
}

