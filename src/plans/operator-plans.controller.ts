import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { etag, ifMatch } from '../common/concurrency';
import { CurrentOperator } from '../common/decorators/current-operator.decorator';
import { OperatorOnly } from '../common/decorators/operator-only.decorator';
import type { Operator } from '../common/interfaces/operator.interface';
import type { OperatorActionView } from '../operators/interfaces/operator-action-view.interface';
import { CreatePlanDto } from './dto/create-plan.dto';
import { PatchPlanDto } from './dto/patch-plan.dto';
import type { OperatorPlanView } from './interfaces/operator-plan-view.interface';
import { PlansService } from './plans.service';

const PlanId = () => Param('id', new ParseUUIDPipe());

function tagged(res: Response, plan: OperatorPlanView): OperatorPlanView {
  res.setHeader('ETag', etag(plan.version));
  return plan;
}

/** Virtue's plan catalog on the operator port. There is no DELETE. */
@Controller('operator/v1/plans')
@OperatorOnly()
export class OperatorPlansController {
  constructor(private readonly plans: PlansService) {}

  @Get()
  async list(): Promise<{ items: OperatorPlanView[] }> {
    return { items: await this.plans.listForOperator() };
  }

  @Get(':id')
  async get(@PlanId() id: string, @Res({ passthrough: true }) res: Response): Promise<OperatorPlanView> {
    return tagged(res, await this.plans.getForOperator(id));
  }

  @Get(':id/actions')
  async actions(@PlanId() id: string): Promise<{ items: OperatorActionView[] }> {
    return { items: await this.plans.actions(id) };
  }

  @Get(':id/tenants')
  tenants(@PlanId() id: string): Promise<{ tenantIds: string[]; truncated: boolean }> {
    return this.plans.tenants(id);
  }

  @Post()
  async create(@Body() dto: CreatePlanDto, @CurrentOperator() operator: Operator, @Res({ passthrough: true }) res: Response): Promise<OperatorPlanView> {
    return tagged(res, await this.plans.create(dto, operator));
  }

  @Patch(':id')
  async update(
    @PlanId() id: string,
    @Body() dto: PatchPlanDto,
    @Headers('if-match') version: string | undefined,
    @CurrentOperator() operator: Operator,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperatorPlanView> {
    return tagged(res, await this.plans.update(id, dto, ifMatch(version), operator));
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  async withdraw(
    @PlanId() id: string,
    @Headers('if-match') version: string | undefined,
    @CurrentOperator() operator: Operator,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperatorPlanView> {
    return tagged(res, await this.plans.setStatus(id, 'WITHDRAWN', ifMatch(version), operator));
  }

  @Post(':id/offer')
  @HttpCode(200)
  async offer(
    @PlanId() id: string,
    @Headers('if-match') version: string | undefined,
    @CurrentOperator() operator: Operator,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperatorPlanView> {
    return tagged(res, await this.plans.setStatus(id, 'OFFERED', ifMatch(version), operator));
  }
}
