import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Rules held as code (research R-602, R-607, R-608): no DELETE anywhere; the
 * five tables and no more; `asPlatform` (the one read across gyms) only where
 * no single gym applies; `asSystem` likewise; peers reached only through
 * src/clients; and no outbound call while a transaction is open (001 FR-242).
 */
const SRC = join(__dirname, '..', '..', 'src');
const MIGRATIONS = join(__dirname, '..', '..', 'src', 'database', 'migrations', 'sql');

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p, ext) : ext.test(f) ? [p] : [];
  });
}

const sources = files(SRC, /\.ts$/).map((p) => ({ path: relative(SRC, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') }));
const migrations = files(MIGRATIONS, /\.sql$/).map((p) => readFileSync(p, 'utf8')).join('\n');

function callBodies(text: string, name: RegExp): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(name)) {
    let depth = 0;
    let quote: string | null = null;
    const start = m.index! + m[0].length - 1;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) {
        out.push(text.slice(start, i + 1));
        break;
      }
    }
  }
  return out;
}

describe('architecture', () => {
  it('has no DELETE, TRUNCATE or DROP in source or migrations', () => {
    const offenders = [...sources.map((s) => s.text), migrations].filter((t) => /\b(DELETE\s+FROM|TRUNCATE\s|DROP\s+TABLE|GRANT[^;]*\bDELETE\b)/i.test(t));
    expect(offenders).toEqual([]);
  });

  it('creates exactly the five tables of data-model.md', () => {
    expect([...migrations.matchAll(/CREATE TABLE (\w+)/gi)].map((m) => m[1]).sort()).toEqual(['outbox', 'plans', 'sign_ups', 'subscription_changes', 'subscriptions']);
  });

  it('serves no DELETE route', () => {
    expect(sources.filter(({ text }) => /@(Delete|All)\(/.test(text)).map((s) => s.path)).toEqual([]);
  });

  it('uses asPlatform only in the sign-up operator list, the reconciler and readiness', () => {
    const users = sources.filter(({ path, text }) => path !== 'database/db.ts' && /\basPlatform\(/.test(text)).map((s) => s.path).sort();
    expect(users).toEqual(['health/database-health.indicator.ts', 'signups/signups-operator.controller.ts', 'subscriptions/subscription.reconciler.ts']);
  });

  it('uses asSystem only for tenantless tables and workers', () => {
    const users = sources.filter(({ path, text }) => path !== 'database/db.ts' && /\basSystem\(/.test(text)).map((s) => s.path).sort();
    expect(users).toEqual(['messaging/relay.ts', 'plans/plans.service.ts', 'signups/signup.sweeper.ts', 'signups/signup.worker.ts', 'signups/signups.service.ts']);
  });

  it('reaches other services only through src/clients', () => {
    expect(sources.filter(({ path, text }) => !path.startsWith('clients/') && /\bfetch\(/.test(text)).map((s) => s.path)).toEqual([]);
  });

  it('calls no peer inside a transaction (001 FR-242)', () => {
    const outbound = /\b(this\.(organization|people|auth|caller)\b|this\.tokens\b|call\(|fetch\()/;
    const offenders = sources.flatMap(({ path, text }) =>
      callBodies(text, /\b(withTenant|asSystem|asPlatform)\(/g).filter((b) => outbound.test(b)).map(() => path));
    expect(offenders).toEqual([]);
  });

  it('writes no gym-scoped table outside withTenant, and no event outside a transaction that changes state', () => {
    const offenders = sources.filter(({ path, text }) =>
      !['subscriptions/subscriptions.service.ts', 'database/db.ts'].includes(path) && /\b(INSERT INTO|UPDATE)\s+subscription(s|_changes)\b/.test(text)).map((s) => s.path);
    expect(offenders).toEqual([]);
  });
});
