import { Module } from '@nestjs/common';
import { OperatorSubscriptionListController } from './subscriptions-list.controller';
import { OperatorSubscriptionController } from './subscriptions-operator.controller';

@Module({ controllers: [OperatorSubscriptionController, OperatorSubscriptionListController] })
export class OperatorSubscriptionModule {}
