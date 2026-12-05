/** The two pre-tenant message types (research R-610, 005 C20 amendment). */
export type SignupMessage = 'SIGNUP_CONFIRMATION' | 'SIGNUP_FAILED';

export interface DeliveryPayload {
  readonly type: SignupMessage;
  readonly to: string;
  readonly variables: Record<string, string>;
  readonly capability?: string;
  readonly capabilityExpiresAt?: string;
}
