import { Module } from '@nestjs/common';
import { EntitlementsController } from './entitlements.controller';
import { StaffSubscriptionController } from './subscriptions-staff.controller';

/** The application port's subscription routes: the gym's own (staff) and entitlements (C10). */
@Module({ controllers: [StaffSubscriptionController, EntitlementsController] })
export class SubscriptionsModule {}
