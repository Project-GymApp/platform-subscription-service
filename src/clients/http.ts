import { ApiError } from '../common/errors/api-error';
import { outboundTraceparent } from '../observability/correlation';
import { Logger, errorCode } from '../observability/logging';

/**
 * One call to another service's contract (plan R-604, R-606): a timeout, NO retry
 * inside the request, and an answer classified for the sign-up worker -
 *
 *  - `ok`        2xx
 *  - `refused`   a 4xx: the owner answered and said no. For good, except 408 and 429.
 *  - `transient` no answer, a timeout, 5xx, 408 or 429: try again later.
 *
 * Never called inside a transaction (tests/architecture/no-call-in-transaction).
 */
export type Outcome = 'ok' | 'refused' | 'transient';

export interface Answer {
  readonly outcome: Outcome;
  readonly status: number;
  readonly body: Record<string, unknown>;
}

export interface CallOptions {
  readonly dependency: string;
  readonly timeoutMs: number;
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly headers: Record<string, string>;
  readonly body?: unknown;
}

const log = new Logger('dependency');

export async function call(url: string, opts: CallOptions): Promise<Answer> {
  try {
    const res = await fetch(url, {
      method: opts.method,
      headers: {
        ...opts.headers,
        traceparent: outboundTraceparent(),
        accept: 'application/json',
        ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      body = {};
    }
    if (res.ok) return { outcome: 'ok', status: res.status, body };
    const transient = res.status >= 500 || res.status === 408 || res.status === 429 || res.status === 401 || res.status === 403;
    // 401/403 here mean our token or grants are wrong or not yet rolled out: waiting for a fix, not a refusal of the sign-up.
    log.warn(`${opts.dependency} answered ${res.status}`);
    return { outcome: transient ? 'transient' : 'refused', status: res.status, body };
  } catch (err) {
    log.warn(`${opts.dependency} unreachable`, { detail: errorCode(err) });
    return { outcome: 'transient', status: 0, body: {} };
  }
}

/** For callers that answer a person at once (availability, attach): no answer is a 503. */
export function requireAnswer(answer: Answer): Answer {
  if (answer.outcome === 'transient') throw ApiError.dependencyUnavailable();
  return answer;
}

/** The problem type's last segment, e.g. `subscription-missing`, or undefined. */
export function problemSlug(body: Record<string, unknown>): string | undefined {
  return typeof body.type === 'string' ? body.type.split('/').pop() : undefined;
}
