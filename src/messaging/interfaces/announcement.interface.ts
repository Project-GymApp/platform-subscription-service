export type SubscriptionEvent = 'subscription.activated' | 'subscription.changed' | 'subscription.cancelled';

export interface Announcement {
  readonly tenantId: string;
  readonly eventType: SubscriptionEvent;
  /** VIRTUE is an operator, who is never named to the gym; SYSTEM, a sign-up. */
  readonly actorType: 'STAFF' | 'VIRTUE' | 'SYSTEM';
  /** The acting staff member; null for anyone else. */
  readonly actorStaffId: string | null;
  readonly payload: Record<string, unknown>;
}
