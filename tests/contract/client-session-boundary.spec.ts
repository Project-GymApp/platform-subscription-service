import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RunningService } from '../support/service';

/**
 * 013 R-902: a client session is refused with 401 - as if unauthenticated -
 * on every route of this service's published API, all of which take a staff
 * session. The document lists every served route (openapi-conformance), so a
 * route added later is covered here too.
 */
const doc = readFileSync(join(__dirname, '..', '..', 'openapi', 'subscription.yaml'), 'utf8');

function documented(): string[] {
  const paths = doc.slice(doc.indexOf('\npaths:'), doc.indexOf('\ncomponents:'));
  const routes: string[] = [];
  let current = '';
  for (const line of paths.split('\n')) {
    const path = /^ {2}(\/\S+):$/.exec(line);
    if (path) current = path[1];
    const method = /^ {4}(get|post|put|patch|delete):/.exec(line);
    if (method) routes.push(`${method[1]} ${current}`);
  }
  return routes.filter((r) => r.includes(' /api/v1/'));
}

describe('contract: client sessions stop at the staff boundary (013 R-902)', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  it('every staff route answers 401 to a client session', async () => {
    const token = await service.issuer.clientSession(randomUUID());
    const routes = documented();
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      const [method, path] = route.split(' ');
      const res = await service.call(method.toUpperCase(), path.replace(/\{[^}]+\}/g, randomUUID()), token, method === 'get' ? undefined : {});
      expect(`${route} ${res.status}`).toBe(`${route} 401`);
    }
  });
});
