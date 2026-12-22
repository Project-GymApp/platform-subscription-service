import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/** What openapi/subscription.yaml says of the operator port. */
type Node = Record<string, unknown>;
const doc = parse(readFileSync(join(__dirname, '..', '..', 'openapi', 'subscription.yaml'), 'utf8')) as Node;

function deref(node: unknown): Node | undefined {
  let n = node as Node | undefined;
  while (n && typeof n.$ref === 'string') {
    n = (n.$ref as string)
      .slice(2)
      .split('/')
      .reduce<unknown>((acc, k) => (acc as Node | undefined)?.[k], doc) as Node | undefined;
  }
  return n;
}

const operatorPaths = () => Object.entries(doc.paths as Record<string, Node>).filter(([path]) => path.startsWith('/operator/v1/'));

/** Every documented operator route that is not a plain read, as `post /operator/v1/…`. */
export const operatorChanges = () =>
  operatorPaths()
    .flatMap(([path, item]) => ['put', 'post', 'delete', 'patch'].filter((m) => item[m]).map((m) => `${m} ${path}`))
    .sort();

/** The name of every field an operator answer can carry, at any depth; errors aside. */
export function fieldsOfAnswers(): string[] {
  const names = new Set<string>();
  const seen = new Set<unknown>();
  const walk = (node: unknown): void => {
    const n = deref(node);
    if (!n || typeof n !== 'object' || seen.has(n)) return;
    seen.add(n);
    for (const [name, value] of Object.entries((n.properties as Node | undefined) ?? {})) {
      names.add(name);
      walk(value);
    }
    walk(n.items);
    for (const part of [n.allOf, n.oneOf, n.anyOf].flatMap((p) => (p as Node[] | undefined) ?? [])) walk(part);
  };
  for (const [, item] of operatorPaths()) {
    for (const method of ['get', 'put', 'post', 'delete', 'patch']) {
      for (const [status, answer] of Object.entries(((item[method] as Node | undefined)?.responses as Node | undefined) ?? {})) {
        if (status.startsWith('2')) for (const content of Object.values((deref(answer)?.content as Record<string, Node> | undefined) ?? {})) walk(content.schema);
      }
    }
  }
  return [...names].sort();
}
