export type SubscriptionEvent = 'subscription.activated' | 'subscription.changed' | 'subscription.cancelled';

export interface Announcement {
  readonly tenantId: string;
  readonly eventType: SubscriptionEvent;
  readonly actorType: 'STAFF' | 'VIRTUE' | 'SYSTEM';
  readonly actorStaffId: string | null;
  readonly payload: Record<string, unknown>;
}
