import type { Request } from 'express';

export interface Session {
  readonly tenantId: string;
  readonly staffId: string;
  readonly perms: readonly string[];
  /** The raw token, forwarded to Organization's C6 (research R-504). */
  readonly token: string;
}

export type AuthenticatedRequest = Request & { auth: Session };
