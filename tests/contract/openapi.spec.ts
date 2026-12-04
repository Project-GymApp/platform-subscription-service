import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RequestMethod, type Type } from '@nestjs/common';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { API_MODULES, OPERATOR_MODULES } from '../../src/app';

/**
 * openapi/subscription.yaml is the published contract: every route served on 8089 and 9089 is documented
 * there, nothing documented is missing, and every operation declares its responses.
 */
const doc = readFileSync(join(__dirname, '..', '..', 'openapi', 'subscription.yaml'), 'utf8');
const paths = doc.slice(doc.indexOf('\npaths:'), doc.indexOf('\ncomponents:'));

function documented(): string[] {
  const routes: string[] = [];
  let current = '';
  for (const line of paths.split('\n')) {
    const path = /^ {2}(\/\S+):$/.exec(line);
    if (path) current = path[1];
    const method = /^ {4}(get|post|put|patch|delete):$/.exec(line);
    if (method) routes.push(`${method[1]} ${current}`);
  }
  return routes;
}

function served(modules: Type[]): string[] {
  const controllers = modules.flatMap((m) => (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, m) as Type[]) ?? []);
  return controllers.flatMap((c) => {
    const base = Reflect.getMetadata(PATH_METADATA, c) as string;
    return Object.getOwnPropertyNames(c.prototype)
      .map((name) => c.prototype[name] as unknown)
      .filter((fn): fn is () => void => typeof fn === 'function' && Reflect.hasMetadata(METHOD_METADATA, fn))
      .map((fn) => {
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, fn) as number].toLowerCase();
        const sub = (Reflect.getMetadata(PATH_METADATA, fn) as string) ?? '/';
        return `${method} /${[base, sub].join('/').replace(/\/+/g, '/').replace(/^\/|\/$/g, '').replace(/:([A-Za-z]+)/g, '{$1}')}`;
      });
  });
}

describe('OpenAPI conformance', () => {
  it('documents exactly the routes served on 8089 and 9089', () => {
    expect(documented().sort()).toEqual([...served(API_MODULES), ...served(OPERATOR_MODULES)].sort());
  });

  it('every operation declares responses and every $ref resolves', () => {
    const operations = paths.split(/\n {4}(?:get|post|put|patch|delete):\n/).slice(1);
    expect(operations).toHaveLength(documented().length);
    for (const op of operations) expect(op).toMatch(/\n {6}responses:\n/);
    const names = new Set([...doc.matchAll(/^ {4}(\w+):$/gm)].map((m) => m[1]));
    for (const [, name] of doc.matchAll(/\$ref: '#\/components\/\w+\/(\w+)'/g)) expect(names.has(name)).toBe(true);
  });

  it('the operator surface sits on 9089 only', () => {
    expect(served(API_MODULES).filter((r) => r.includes('/operator/'))).toEqual([]);
    expect(served(OPERATOR_MODULES).filter((r) => !r.includes('/operator/v1/'))).toEqual([]);
  });
});
