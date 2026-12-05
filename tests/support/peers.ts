import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * What Organization answers to completing a gym when the gym has no active subscription: the same body as
 * `ApiException.subscriptionMissing()` there (tests/contract/organization-completion.spec.ts holds the two together).
 */
export const SUBSCRIPTION_MISSING = {
  type: 'https://virtue.app/errors/subscription-missing',
  title: 'Subscription missing',
  status: 422,
  detail: 'The gym has no active subscription.',
} as const;

export type Peer = 'organization' | 'people' | 'auth';

export interface Seen {
  readonly peer: Peer;
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingMessage['headers'];
  readonly body: Record<string, unknown>;
}

/**
 * Stand-ins for Organization, People and Auth: three servers with the state
 * those owners keep, idempotent as the real ones.
 * `down` makes a peer answer 503; `refuse` makes the next call to a path answer
 * a given status. `calls` records every request.
 */
export class FakePeers {
  readonly calls: Seen[] = [];
  readonly down = new Set<Peer>();
  readonly refuse = new Map<string, number>();
  /** slug -> tenant id. */
  readonly gyms = new Map<string, string>();
  readonly complete = new Set<string>();
  readonly people = new Map<string, { staffId: string; email: string }>();
  readonly access = new Map<string, string>();
  /** tenant id -> causes holding it suspended. */
  readonly suspensions = new Map<string, Set<string>>();
  /** Slugs Organization says are taken or reserved, without a gym. */
  readonly reserved = new Set<string>();
  /** Gyms that exist as far as Organization's status check is concerned. */
  readonly known = new Set<string>();
  /** Gyms for which the stand-in refuses to complete, as Organization does without an active subscription. */
  readonly unsubscribed = new Set<string>();
  private readonly servers = new Map<Peer, { server: Server; url: string }>();

  static async start(): Promise<FakePeers> {
    const p = new FakePeers();
    for (const peer of ['organization', 'people', 'auth'] as const) {
      const server = createServer((req, res) => void p.handle(peer, req, res));
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      p.servers.set(peer, { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    }
    return p;
  }

  url(peer: Peer): string {
    return this.servers.get(peer)!.url;
  }

  callsTo(peer: Peer, method?: string, pathPart?: string): Seen[] {
    return this.calls.filter((c) => c.peer === peer && (!method || c.method === method) && (!pathPart || c.path.includes(pathPart)));
  }

  private async handle(peer: Peer, req: IncomingMessage, res: ServerResponse): Promise<void> {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const path = req.url ?? '';
    const method = req.method ?? 'GET';
    this.calls.push({ peer, method, path, headers: req.headers, body });
    const reply = (status: number, json?: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(json === undefined ? undefined : JSON.stringify(json));
    };
    if (this.down.has(peer)) return reply(503);
    const forced = this.refuse.get(`${method} ${path}`) ?? this.refuse.get(`${method} *${peer}`);
    if (forced) {
      this.refuse.delete(`${method} ${path}`);
      return reply(forced, { type: 'https://virtue/problems/refused' });
    }
    if (!req.headers.authorization?.startsWith('Bearer ')) return reply(401);

    if (peer === 'organization') return this.organization(method, path, body, reply);
    if (peer === 'people') {
      const m = /^\/internal\/v1\/tenants\/([^/]+)\/owner$/.exec(path);
      if (method === 'POST' && m) {
        const key = `${m[1]}`;
        const found = this.people.get(key);
        if (found) return reply(200, { staffId: found.staffId });
        const staffId = randomUUID();
        this.people.set(key, { staffId, email: String(body.email) });
        return reply(201, { staffId });
      }
    }
    if (peer === 'auth') {
      const m = /^\/internal\/v1\/tenants\/([^/]+)\/owner$/.exec(path);
      if (method === 'PUT' && m) {
        const created = !this.access.has(m[1]);
        this.access.set(m[1], String(body.staffId));
        return reply(created ? 201 : 200, { staffId: body.staffId });
      }
    }
    return reply(404);
  }

  private organization(method: string, path: string, body: Record<string, unknown>, reply: (s: number, j?: unknown) => void): void {
    if (method === 'POST' && path === '/internal/v1/tenants') {
      const slug = String(body.slug);
      const existing = this.gyms.get(slug);
      // Same Idempotency-Key replays: the stand-in cannot tell a replay from a clash, so a known slug owned here replays.
      if (existing) return reply(200, { tenantId: existing });
      if (this.reserved.has(slug)) return reply(409, { type: 'https://virtue/problems/slug-taken' });
      const tenantId = randomUUID();
      this.gyms.set(slug, tenantId);
      this.known.add(tenantId);
      return reply(201, { tenantId });
    }
    let m = /^\/internal\/v1\/tenants\/slug-check\/(.+)$/.exec(path);
    if (method === 'GET' && m) {
      const slug = decodeURIComponent(m[1]);
      return reply(200, { usable: !this.gyms.has(slug) && !this.reserved.has(slug) });
    }
    m = /^\/internal\/v1\/tenants\/([^/]+)\/complete$/.exec(path);
    if (method === 'POST' && m) {
      if (this.unsubscribed.has(m[1])) return reply(422, SUBSCRIPTION_MISSING);
      this.complete.add(m[1]);
      return reply(200, { status: 'COMPLETE' });
    }
    m = /^\/internal\/v1\/tenants\/([^/]+)\/suspensions\/([A-Z]+)$/.exec(path);
    if (m && (method === 'PUT' || method === 'DELETE')) {
      const set = this.suspensions.get(m[1]) ?? new Set<string>();
      if (method === 'PUT') set.add(m[2]);
      else set.delete(m[2]);
      this.suspensions.set(m[1], set);
      return reply(204);
    }
    m = /^\/internal\/v1\/tenants\/([^/]+)\/status$/.exec(path);
    if (method === 'GET' && m) return this.known.has(m[1]) ? reply(200, { status: 'ACTIVE' }) : reply(404);
    return reply(404);
  }

  async stop(): Promise<void> {
    for (const { server } of this.servers.values()) {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }
}
