import type { INestApplicationContext } from '@nestjs/common';
import { createCore, serve, shutdown } from '../../src/app';
import type { Listeners } from '../../src/common/interfaces/listeners.interface';
import { Broker } from '../../src/messaging/broker';
import { appUrl, ownerUrl } from './db';
import { FakePeers } from './peers';
import { TestIssuer } from './tokens';

export const OPERATOR_CREDENTIAL = 'test_operator_credential_0123456789';
export const TERMS = '2026-12-01';
export const PRIVACY = '2026-12-02';

export interface Published {
  readonly exchange: string;
  readonly routingKey: string;
  readonly body: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  readonly options: { messageId: string; expiration?: string };
}

/** One running instance with its own Auth stand-in, stand-ins for Organization, People and Auth, and a fake broker. */
export class RunningService {
  /** Everything the relay handed the broker, in order. */
  readonly published: Published[] = [];
  brokerDown = false;

  private constructor(
    readonly core: INestApplicationContext,
    readonly listeners: Listeners,
    readonly issuer: TestIssuer,
    readonly peers: FakePeers,
    readonly base: string,
    readonly operator: string,
  ) {}

  static async start(overrides: Record<string, string> = {}): Promise<RunningService> {
    const issuer = await TestIssuer.start();
    const peers = await FakePeers.start();
    const core = await createCore({
      DATABASE_URL: appUrl(),
      MIGRATION_DATABASE_URL: ownerUrl(),
      BROKER_URL: 'amqp://guest:guest@127.0.0.1:1',
      AUTH_JWKS_URL: issuer.jwksUrl,
      AUTH_TOKEN_URL: issuer.tokenUrl,
      PLATFORM_SUBSCRIPTION_KEY_FILE: issuer.keyFile,
      PLATFORM_SUBSCRIPTION_KEY_ID: 'test-client-1',
      ORGANIZATION_BASE_URL: peers.url('organization'),
      PEOPLE_BASE_URL: peers.url('people'),
      AUTH_BASE_URL: peers.url('auth'),
      OPERATOR_CREDENTIAL,
      DELIVERY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      RATE_LIMIT_KEY: 'test_rate_limit_key_0123456789',
      TERMS_VERSION: TERMS,
      TERMS_URL: 'https://virtue.test/terms',
      PRIVACY_VERSION: PRIVACY,
      PRIVACY_URL: 'https://virtue.test/privacy',
      STEP_TIMEOUT_MS: '1000',
      WORKER_POLL_MS: '200',
      RELAY_INTERVAL_MS: '100',
      RECONCILE_INTERVAL_MS: '200',
      SIGNUPS_PER_SOURCE_HOUR: '100000',
      SIGNUPS_PER_EMAIL_HOUR: '100000',
      ...overrides,
    });
    const listeners = await serve(core, { application: 0, operator: 0, management: 0 });
    const url = async (app: Listeners['application']) => (await app.getUrl()).replace('[::1]', '127.0.0.1');
    const svc = new RunningService(core, listeners, issuer, peers, await url(listeners.application), await url(listeners.operator));
    // The relay talks to this instead of RabbitMQ.
    const broker = core.get(Broker, { strict: false });
    broker.publish = (exchange, routingKey, body, options) => {
      if (svc.brokerDown) return Promise.reject(new Error('broker down'));
      svc.published.push({ exchange, routingKey, body: body as Published['body'], options });
      return Promise.resolve();
    };
    return svc;
  }

  async managementUrl(): Promise<string> {
    return (await this.listeners.management.getUrl()).replace('[::1]', '127.0.0.1');
  }

  private async send(base: string, method: string, path: string, headers: Record<string, string>, body?: unknown) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const retryAfter = res.headers.get('retry-after');
    const etag = res.headers.get('etag') ?? undefined;
    const cacheControl = res.headers.get('cache-control') ?? undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as any, text, retryAfter, etag, cacheControl };
  }

  /** The application port: public, staff (session) or internal (service token). */
  call(method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) {
    return this.send(this.base, method, path, { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body);
  }

  /** The operator port, with the credential unless told otherwise. */
  op(method: string, path: string, body?: unknown, headers: Record<string, string> = { 'x-operator-credential': OPERATOR_CREDENTIAL }) {
    return this.send(this.operator, method, path, headers, body);
  }

  /** The operator port as the console uses it: an operator's token and, on a change, the version read. */
  async console(method: string, path: string, body?: unknown, { ifMatch, operatorId }: { ifMatch?: string; operatorId?: string } = {}) {
    const authorization = `Bearer ${await this.issuer.operatorToken({ sub: operatorId })}`;
    return this.op(method, path, body, { authorization, ...(ifMatch ? { 'if-match': ifMatch } : {}) });
  }

  async stop(): Promise<void> {
    await shutdown(this.core, this.listeners);
    await this.peers.stop();
    await this.issuer.stop();
  }
}
