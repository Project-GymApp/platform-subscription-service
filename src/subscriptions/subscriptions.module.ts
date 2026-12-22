import { Module } from '@nestjs/common';
import { EntitlementsController } from './entitlements.controller';
import { StaffSubscriptionController } from './subscriptions-staff.controller';

@Module({ controllers: [StaffSubscriptionController, EntitlementsController] })
export class SubscriptionsModule {}
