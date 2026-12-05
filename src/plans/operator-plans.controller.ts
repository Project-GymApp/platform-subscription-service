import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsObject, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { ApiError } from '../common/errors/api-error';
import { Trim } from '../common/validators/trim';
import { OperatorOnly } from '../common/decorators/operator-only.decorator';
import { type Plan, PlansService } from './plans';

const PRICE = /^\d{1,10}(\.\d{1,2})?$/;

class CreatePlanDto {
  @Trim() @IsString() @Length(1, 80) name!: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @Matches(PRICE) monthlyPrice!: string;
  @Matches(PRICE) yearlyPrice!: string;
  @Matches(/^[A-Z]{3}$/) currency!: string;
}

class PatchPlanDto {
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @Matches(PRICE) monthlyPrice?: string;
  @IsOptional() @Matches(PRICE) yearlyPrice?: string;
  @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
  @IsOptional() @IsObject() @Type(() => Object) entitlements?: Record<string, unknown>;
}

/** Virtue's plan catalog on the operator port (contracts/operator-api.md, Plans). There is no DELETE. */
@Controller('operator/v1/plans')
@OperatorOnly()
export class OperatorPlansController {
  constructor(private readonly plans: PlansService) {}

  @Get()
  list(): Promise<Plan[]> {
    return this.plans.list();
  }

  @Get(':id')
  async get(@Param('id', new ParseUUIDPipe()) id: string): Promise<Plan> {
    const plan = await this.plans.get(id);
    if (!plan) throw ApiError.notFound();
    return plan;
  }

  @Post()
  create(@Body() dto: CreatePlanDto): Promise<Plan> {
    return this.plans.create(dto);
  }

  @Patch(':id')
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: PatchPlanDto): Promise<Plan> {
    return this.plans.update(id, dto);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  withdraw(@Param('id', new ParseUUIDPipe()) id: string): Promise<Plan> {
    return this.plans.setStatus(id, 'WITHDRAWN');
  }

  @Post(':id/offer')
  @HttpCode(200)
  offer(@Param('id', new ParseUUIDPipe()) id: string): Promise<Plan> {
    return this.plans.setStatus(id, 'OFFERED');
  }
}

@Module({ controllers: [OperatorPlansController] })
export class OperatorPlansModule {}
