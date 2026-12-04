import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { Metrics } from '../observability/metrics';
import { type Answer, call } from './http';
import { ServiceTokenClient } from './service-token.client';

/**
 * Calls to Organization (C27-C30, C7), People (C31) and Auth (C32), each
 * authenticated with a C21 service token, naming the gym where the contract
 * does, with `STEP_TIMEOUT_MS` and no retry inside a request (contracts/calls.md).
 * The caller classifies the Answer; this class only transports.
 */
export interface NewGym {
  readonly slug: string;
  readonly name: string;
  readonly currency: string;
  readonly timezone: string;
}

export interface NewOwner {
  readonly documentType: string;
  readonly documentNumber: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly positionName: string;
}

@Injectable()
export class Peers {
  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly tokens: ServiceTokenClient,
    private readonly metrics: Metrics,
  ) {}

  /** C27 */
  createGym(signupId: string, gym: NewGym): Promise<Answer> {
    return this.org('POST', '/internal/v1/tenants', 'organization:tenant-provision', {
      key: `signup:${signupId}`,
      body: { slug: gym.slug, name: gym.name, email: null, phone: null, currency: gym.currency, timezone: gym.timezone, enrollmentFee: 0 },
    });
  }

  /** C31 */
  createOwner(signupId: string, tenantId: string, owner: NewOwner): Promise<Answer> {
    return this.people('POST', `/internal/v1/tenants/${tenantId}/owner`, tenantId, `signup:${signupId}:owner`, { ...owner, phone: null });
  }

  /** C32 */
  createAccess(tenantId: string, staffId: string, email: string, displayName: string): Promise<Answer> {
    return this.auth('PUT', `/internal/v1/tenants/${tenantId}/owner`, { staffId, email, displayName });
  }

  /** C28 */
  completeGym(signupId: string, tenantId: string, ownerStaffId: string): Promise<Answer> {
    return this.org('POST', `/internal/v1/tenants/${tenantId}/complete`, 'organization:tenant-complete', {
      key: `signup:${signupId}:complete`,
      tenantId,
      body: { ownerStaffId },
    });
  }

  /** C29 */
  suspend(tenantId: string): Promise<Answer> {
    return this.org('PUT', `/internal/v1/tenants/${tenantId}/suspensions/SUBSCRIPTION`, 'organization:tenant-suspension', { tenantId });
  }

  lift(tenantId: string): Promise<Answer> {
    return this.org('DELETE', `/internal/v1/tenants/${tenantId}/suspensions/SUBSCRIPTION`, 'organization:tenant-suspension', { tenantId });
  }

  /** C30 */
  slugUsable(slug: string): Promise<Answer> {
    return this.org('GET', `/internal/v1/tenants/slug-check/${encodeURIComponent(slug)}`, 'organization:slug-check', { timeoutMs: 2000 });
  }

  /** C7 */
  tenantStatus(tenantId: string): Promise<Answer> {
    return this.org('GET', `/internal/v1/tenants/${tenantId}/status`, 'organization:tenant-status', { tenantId, timeoutMs: 2000 });
  }

  private org(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    _scope: string,
    o: { key?: string; tenantId?: string; body?: unknown; timeoutMs?: number } = {},
  ): Promise<Answer> {
    return this.send('organization', this.config.get('ORGANIZATION_BASE_URL', { infer: true }), method, path, o);
  }

  private people(method: 'POST', path: string, tenantId: string, key: string, body: unknown): Promise<Answer> {
    return this.send('people', this.config.get('PEOPLE_BASE_URL', { infer: true }), method, path, { key, tenantId, body });
  }

  private auth(method: 'PUT', path: string, body: unknown): Promise<Answer> {
    return this.send('auth', this.config.get('AUTH_BASE_URL', { infer: true }), method, path, { body });
  }

  private async send(
    target: 'organization' | 'people' | 'auth',
    base: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    o: { key?: string; tenantId?: string; body?: unknown; timeoutMs?: number },
  ): Promise<Answer> {
    let token: string;
    try {
      token = await this.tokens.token(AUDIENCE[target], SCOPES[target]);
    } catch {
      this.metrics.call(target, 'unavailable');
      return { outcome: 'transient', status: 0, body: {} };
    }
    const answer = await call(new URL(path, base).toString(), {
      dependency: target,
      timeoutMs: o.timeoutMs ?? this.config.get('STEP_TIMEOUT_MS', { infer: true }),
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(o.tenantId ? { 'x-virtue-tenant-id': o.tenantId } : {}),
        ...(o.key ? { 'idempotency-key': o.key } : {}),
      },
      body: o.body,
    });
    this.metrics.call(target, answer.outcome === 'ok' ? 'ok' : answer.outcome === 'refused' ? 'refused' : 'unavailable');
    return answer;
  }
}

const AUDIENCE = { organization: 'organization', people: 'people', auth: 'auth' } as const;

/**
 * Scopes asked of Auth per audience: everything this service is granted there
 * (001 service-tokens.md). One cached token per audience carries them all.
 */
const SCOPES = {
  organization: 'organization:tenant-provision organization:tenant-complete organization:tenant-suspension organization:slug-check organization:tenant-status',
  people: 'people:owner-create',
  auth: 'auth:owner-provision',
} as const;
