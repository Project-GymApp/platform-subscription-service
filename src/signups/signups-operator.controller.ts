import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { OperatorOnly } from '../common/decorators/operator-only.decorator';
import { ApiError } from '../common/errors/api-error';
import { ListSignupsDto } from './dto/list-signups.dto';
import { SignupWorker } from './signup.worker';
import { SignupsOperatorService } from './signups-operator.service';

/** Sign-ups on the operator port (contracts/operator-api.md, Sign-ups). */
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

  @Get(':id')
  async get(@Param('id', new ParseUUIDPipe()) id: string) {
    const found = await this.signups.get(id);
    if (!found) throw ApiError.notFound();
    return found;
  }

  /** A failed or stuck sign-up tries again from the step it reached, now. */
  @Post(':id/resume')
  @HttpCode(200)
  async resume(@Param('id', new ParseUUIDPipe()) id: string) {
    const resumed = await this.signups.resume(id);
    this.worker.kick();
    return resumed;
  }
}
