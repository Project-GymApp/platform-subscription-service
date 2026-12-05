import type { Request } from 'express';

export interface Session {
  readonly tenantId: string;
  readonly staffId: string;
  readonly perms: readonly string[];
  /** The raw token, forwarded to Organization. */
  readonly token: string;
}

export type AuthenticatedRequest = Request & { auth: Session };
