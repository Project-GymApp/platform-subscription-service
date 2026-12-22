import { Controller, Get, Query } from '@nestjs/common';
import { OperatorOnly } from '../common/decorators/operator-only.decorator';
import { ListSubscriptionsDto } from './dto/list-subscriptions.dto';
import type { SubscriptionSummary } from './interfaces/subscription-summary.interface';
import { SubscriptionsService } from './subscriptions.service';

@Controller('operator/v1/subscriptions')
@OperatorOnly()
export class OperatorSubscriptionListController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Get()
  async list(@Query() { tenantIds }: ListSubscriptionsDto): Promise<{ items: SubscriptionSummary[] }> {
    return { items: await this.subscriptions.summaries(tenantIds) };
  }
}
