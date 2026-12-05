import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { Metrics } from '../observability/metrics';
import { call } from './http';
import type { Answer } from './interfaces/answer.interface';
import type { Peer, PeerRequest } from './interfaces/peer-request.interface';
import { ServiceTokenClient } from './service-token.client';

const BASE_URL = { organization: 'ORGANIZATION_BASE_URL', people: 'PEOPLE_BASE_URL', auth: 'AUTH_BASE_URL' } as const;

/**
 * Scopes asked of Auth per audience: everything this service is granted there
 * (001 service-tokens.md). One cached token per audience carries them all.
 */
const SCOPES = {
  organization: 'organization:tenant-provision organization:tenant-complete organization:tenant-suspension organization:slug-check organization:tenant-status',
  people: 'people:owner-create',
  auth: 'auth:owner-provision',
} as const;

/**
 * The transport the three peer clients share: a C21 service token for the
 * peer's audience, the gym named where the contract does, `STEP_TIMEOUT_MS`
 * and no retry inside a request (contracts/calls.md). The caller classifies
 * the Answer; this class only transports.
 */
@Injectable()
export class PeerCaller {
  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly tokens: ServiceTokenClient,
    private readonly metrics: Metrics,
  ) {}

  async send(target: Peer, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, o: PeerRequest = {}): Promise<Answer> {
    let token: string;
    try {
      token = await this.tokens.token(target, SCOPES[target]);
    } catch {
      this.metrics.call(target, 'unavailable');
      return { outcome: 'transient', status: 0, body: {} };
    }
    const answer = await call(new URL(path, this.config.get(BASE_URL[target], { infer: true })).toString(), {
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
