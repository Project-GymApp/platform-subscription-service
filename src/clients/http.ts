import { ApiError } from '../common/errors/api-error';
import { parseAs } from '../common/validation/parse-as';
import type { Answer } from './interfaces/answer.interface';
import { ProblemDto } from './dto/problem.dto';

export function outcomeOf(status: number): Answer['outcome'] {
  if (status >= 200 && status < 300) return 'ok';
  const transient = status >= 500 || status === 408 || status === 429 || status === 401 || status === 403;
  return transient ? 'transient' : 'refused';
}

export function bodyOf(data: unknown): Record<string, unknown> {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
}

export function requireAnswer(answer: Answer): Answer {
  if (answer.outcome === 'transient') throw ApiError.dependencyUnavailable();
  return answer;
}

export function problemSlug(body: Record<string, unknown>): string | undefined {
  try {
    return parseAs(ProblemDto, body).type?.split('/').pop();
  } catch {
    return undefined;
  }
}
