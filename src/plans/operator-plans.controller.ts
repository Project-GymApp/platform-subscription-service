import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiError } from '../common/errors/api-error';
import { OperatorOnly } from '../common/decorators/operator-only.decorator';
import { CreatePlanDto } from './dto/create-plan.dto';
import { PatchPlanDto } from './dto/patch-plan.dto';
import type { PlanView } from './interfaces/plan-view.interface';
import { PlansService } from './plans.service';

/** Virtue's plan catalog on the operator port (contracts/operator-api.md, Plans). There is no DELETE. */
@Controller('operator/v1/plans')
@OperatorOnly()
export class OperatorPlansController {
  constructor(private readonly plans: PlansService) {}

  @Get()
  list(): Promise<PlanView[]> {
    return this.plans.list();
  }

  @Get(':id')
  async get(@Param('id', new ParseUUIDPipe()) id: string): Promise<PlanView> {
    const plan = await this.plans.get(id);
    if (!plan) throw ApiError.notFound();
    return plan;
  }

  @Post()
  create(@Body() dto: CreatePlanDto): Promise<PlanView> {
    return this.plans.create(dto);
  }

  @Patch(':id')
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: PatchPlanDto): Promise<PlanView> {
    return this.plans.update(id, dto);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  withdraw(@Param('id', new ParseUUIDPipe()) id: string): Promise<PlanView> {
    return this.plans.setStatus(id, 'WITHDRAWN');
  }

  @Post(':id/offer')
  @HttpCode(200)
  offer(@Param('id', new ParseUUIDPipe()) id: string): Promise<PlanView> {
    return this.plans.setStatus(id, 'OFFERED');
  }
}

