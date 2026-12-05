import { ApiError } from '../common/errors/api-error';
import { parseAs } from '../common/validation/parse-as';
import type { Answer } from './interfaces/answer.interface';
import { ProblemDto } from './dto/problem.dto';

/**
 * Classifying a peer's status for the sign-up worker (plan R-604, R-606):
 *
 *  - `ok`        2xx
 *  - `refused`   a 4xx: the owner answered and said no. For good, except 408 and 429.
 *  - `transient` no answer, a timeout, 5xx, 408 or 429: try again later.
 *
 * 401/403 also count as transient: our token or grants are wrong or not yet
 * rolled out - waiting for a fix, not a refusal of the sign-up.
 */
export function outcomeOf(status: number): Answer['outcome'] {
  if (status >= 200 && status < 300) return 'ok';
  const transient = status >= 500 || status === 408 || status === 429 || status === 401 || status === 403;
  return transient ? 'transient' : 'refused';
}

/** A response body as an object; anything that did not parse as one reads as `{}`. */
export function bodyOf(data: unknown): Record<string, unknown> {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
}

/** For callers that answer a person at once (availability, attach): no answer is a 503. */
export function requireAnswer(answer: Answer): Answer {
  if (answer.outcome === 'transient') throw ApiError.dependencyUnavailable();
  return answer;
}

/** The problem type's last segment, e.g. `subscription-missing`, or undefined. */
export function problemSlug(body: Record<string, unknown>): string | undefined {
  try {
    return parseAs(ProblemDto, body).type?.split('/').pop();
  } catch {
    return undefined;
  }
}
