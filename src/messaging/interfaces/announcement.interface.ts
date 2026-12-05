export type SubscriptionEvent = 'subscription.activated' | 'subscription.changed' | 'subscription.cancelled';

export interface Announcement {
  readonly tenantId: string;
  readonly eventType: SubscriptionEvent;
  /** The acting staff member; null for the operator and for sign-up (SYSTEM). */
  readonly actorStaffId: string | null;
  readonly payload: Record<string, unknown>;
}
