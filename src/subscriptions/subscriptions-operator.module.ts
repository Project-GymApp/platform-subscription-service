import { Module } from '@nestjs/common';
import { OperatorSubscriptionListController } from './subscriptions-list.controller';
import { OperatorSubscriptionController } from './subscriptions-operator.controller';

/** Kept apart from SubscriptionsModule: these routes open only on the operator port. */
@Module({ controllers: [OperatorSubscriptionController, OperatorSubscriptionListController] })
export class OperatorSubscriptionModule {}
