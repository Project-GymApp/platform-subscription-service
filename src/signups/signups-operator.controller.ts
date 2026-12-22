import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentOperator } from '../common/decorators/current-operator.decorator';
import { OperatorOnly } from '../common/decorators/operator-only.decorator';
import { ApiError } from '../common/errors/api-error';
import type { Operator } from '../common/interfaces/operator.interface';
import { ListSignupsDto } from './dto/list-signups.dto';
import { SignupWorker } from './signup.worker';
import { SignupsOperatorService } from './signups-operator.service';

@Controller('operator/v1/signups')
@OperatorOnly()
export class OperatorSignupsController {
  constructor(
    private readonly signups: SignupsOperatorService,
    private readonly worker: SignupWorker,
  ) {}

  @Get()
  list(@Query() q: ListSignupsDto) {
    return this.signups.list(q);
  }

  /** Before `:id`, which would take it for one. */
  @Get('summary')
  summary() {
    return this.signups.summary();
  }

  @Get(':id')
  async get(@Param('id', new ParseUUIDPipe()) id: string) {
    const found = await this.signups.get(id);
    if (!found) throw ApiError.notFound();
    return found;
  }

  @Post(':id/resume')
  @HttpCode(200)
  async resume(@Param('id', new ParseUUIDPipe()) id: string, @CurrentOperator() operator: Operator) {
    const resumed = await this.signups.resume(id, operator);
    this.worker.kick();
    return resumed;
  }
}
