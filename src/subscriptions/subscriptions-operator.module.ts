import { Module } from '@nestjs/common';
import { OperatorSubscriptionController } from './subscriptions-operator.controller';

/** Kept apart from SubscriptionsModule: these routes open only on the operator port. */
@Module({ controllers: [OperatorSubscriptionController] })
export class OperatorSubscriptionModule {}
