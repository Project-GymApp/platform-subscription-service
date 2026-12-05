import { Injectable } from '@nestjs/common';
import type { Answer } from './interfaces/answer.interface';
import type { NewGym } from './interfaces/new-gym.interface';
import { PeerCaller } from './peer-caller.service';

/** Calls to Organization (C27-C30, C7). */
@Injectable()
export class OrganizationClient {
  constructor(private readonly caller: PeerCaller) {}

  /** C27, organization:tenant-provision */
  createGym(signupId: string, gym: NewGym): Promise<Answer> {
    return this.caller.send('organization', 'POST', '/internal/v1/tenants', {
      key: `signup:${signupId}`,
      body: { slug: gym.slug, name: gym.name, email: null, phone: null, currency: gym.currency, timezone: gym.timezone, enrollmentFee: 0 },
    });
  }

  /** C28, organization:tenant-complete */
  completeGym(signupId: string, tenantId: string, ownerStaffId: string): Promise<Answer> {
    return this.caller.send('organization', 'POST', `/internal/v1/tenants/${tenantId}/complete`, {
      key: `signup:${signupId}:complete`,
      tenantId,
      body: { ownerStaffId },
    });
  }

  /** C29, organization:tenant-suspension */
  suspend(tenantId: string): Promise<Answer> {
    return this.caller.send('organization', 'PUT', `/internal/v1/tenants/${tenantId}/suspensions/SUBSCRIPTION`, { tenantId });
  }

  lift(tenantId: string): Promise<Answer> {
    return this.caller.send('organization', 'DELETE', `/internal/v1/tenants/${tenantId}/suspensions/SUBSCRIPTION`, { tenantId });
  }

  /** C30, organization:slug-check */
  slugUsable(slug: string): Promise<Answer> {
    return this.caller.send('organization', 'GET', `/internal/v1/tenants/slug-check/${encodeURIComponent(slug)}`, { timeoutMs: 2000 });
  }

  /** C7, organization:tenant-status */
  tenantStatus(tenantId: string): Promise<Answer> {
    return this.caller.send('organization', 'GET', `/internal/v1/tenants/${tenantId}/status`, { tenantId, timeoutMs: 2000 });
  }
}
