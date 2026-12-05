import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';
import type { AppConfig } from '../config/app-config';
import { outboundTraceparent } from '../observability/correlation';
import { Logger, errorCode } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { bodyOf, outcomeOf } from './http';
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
 * for the whole request and no retry inside it (contracts/calls.md). Every
 * status is an answer (`validateStatus`), classified by `outcomeOf`; no answer
 * at all is transient. Never called inside a transaction
 * (tests/architecture/no-call-in-transaction).
 */
@Injectable()
export class PeerCaller {
  private readonly log = new Logger('dependency');

  constructor(
    private readonly http: HttpService,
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
    const answer = await this.request(target, method, path, token, o);
    this.metrics.call(target, answer.outcome === 'ok' ? 'ok' : answer.outcome === 'refused' ? 'refused' : 'unavailable');
    return answer;
  }

  private async request(target: Peer, method: string, path: string, token: string, o: PeerRequest): Promise<Answer> {
    try {
      const res = await firstValueFrom(
        this.http.request({
          url: new URL(path, this.config.get(BASE_URL[target], { infer: true })).toString(),
          method,
          headers: {
            authorization: `Bearer ${token}`,
            ...(o.tenantId ? { 'x-virtue-tenant-id': o.tenantId } : {}),
            ...(o.key ? { 'idempotency-key': o.key } : {}),
            traceparent: outboundTraceparent(),
            accept: 'application/json',
            ...(o.body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          data: o.body,
          validateStatus: () => true,
          signal: AbortSignal.timeout(o.timeoutMs ?? this.config.get('STEP_TIMEOUT_MS', { infer: true })),
        }),
      );
      const outcome = outcomeOf(res.status);
      if (outcome !== 'ok') this.log.warn(`${target} answered ${res.status}`);
      return { outcome, status: res.status, body: bodyOf(res.data) };
    } catch (err) {
      this.log.warn(`${target} unreachable`, { detail: errorCode(err) });
      return { outcome: 'transient', status: 0, body: {} };
    }
  }
}
