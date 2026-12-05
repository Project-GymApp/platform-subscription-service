export type Peer = 'organization' | 'people' | 'auth';

export interface PeerRequest {
  readonly key?: string;
  readonly tenantId?: string;
  readonly body?: unknown;
  readonly timeoutMs?: number;
}
