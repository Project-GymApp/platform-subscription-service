/** The two message types sent before a gym exists. */
export type SignupMessage = 'SIGNUP_CONFIRMATION' | 'SIGNUP_FAILED';

export interface DeliveryPayload {
  readonly type: SignupMessage;
  readonly to: string;
  readonly variables: Record<string, string>;
  readonly capability?: string;
  readonly capabilityExpiresAt?: string;
}
