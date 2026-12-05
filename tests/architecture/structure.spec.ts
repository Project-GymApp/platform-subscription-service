import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * Constitution v1.6.0 rule 4 and specs/011 contracts/service-template.md as
 * code (research R-709): one building block per file, and DTOs, entities and
 * exported types each in their own folder.
 */
const SRC = join(__dirname, '..', '..', 'src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

const sources = files(SRC).map((p) => ({ path: relative(SRC, p).split(sep).join('/'), text: readFileSync(p, 'utf8') }));
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;
const inFolder = (path: string, folder: string) => path.split('/').slice(0, -1).includes(folder);

const BLOCK = /^@(Module|Controller|Injectable|Entity)\(/gm;
const EXPORTED_CLASS = /^export (abstract )?class /gm;
const VALIDATED_PROPERTY = /^\s+@(Is[A-Z]\w*|Matches|Min|Max|MinLength|MaxLength|Length|Array[A-Z]\w*|ValidateNested|Validate)\(/m;
const EXPORTED_TYPE = /^export (interface|type) /m;

/** Files not yet split; empties by T039, then this list goes. */
const PENDING: string[] = [
  'app.ts',
  'clients/http.ts',
  'clients/peers.ts',
  'common/error.filter.ts',
  'config/app-config.ts',
  'core.module.ts',
  'database/db.ts',
  'health/health.controller.ts',
  'messaging/cipher.ts',
  'messaging/outbox.ts',
  'observability/correlation.ts',
  'observability/logging.ts',
  'plans/operator-plans.controller.ts',
  'plans/plans.ts',
  'security/session.guard.ts',
  'signups/operator.controller.ts',
  'signups/public.controller.ts',
  'signups/signups.ts',
  'subscriptions/dto.ts',
  'subscriptions/entitlements.controller.ts',
  'subscriptions/operator.controller.ts',
  'subscriptions/staff.controller.ts',
  'subscriptions/subscriptions.ts',
  'subscriptions/view.ts',
];

function violations(): string[] {
  return sources
    .filter(({ path, text }) => {
      if (count(text, BLOCK) > 1 || count(text, EXPORTED_CLASS) > 1) return true;
      if (/^@Entity\(/m.test(text) && !inFolder(path, 'entities')) return true;
      if (VALIDATED_PROPERTY.test(text) && !inFolder(path, 'dto') && !path.startsWith('config/')) return true;
      if (EXPORTED_TYPE.test(text) && !inFolder(path, 'interfaces')) return true;
      return false;
    })
    .map(({ path }) => path)
    .sort();
}

describe('architecture: source structure', () => {
  it('found the source tree', () => {
    expect(sources.length).toBeGreaterThan(10);
  });

  it('declares one building block per file, with DTOs, entities and exported types in their folders', () => {
    expect(violations()).toEqual(PENDING);
  });
});
