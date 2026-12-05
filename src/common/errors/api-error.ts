/** 001's error shape: a fixed slug and title per refusal; nothing from the request is echoed. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly slug: string,
    readonly title: string,
    readonly detail?: string,
    readonly fields: readonly string[] = [],
    /** Figures the caller needs to act, e.g. the new total (research R-415). Never request values. */
    readonly extra: Record<string, unknown> = {},
    readonly retryAfterS?: number,
  ) {
    super(title);
  }

  static unauthorized(): ApiError {
    return new ApiError(401, 'unauthorized', 'Authentication required');
  }

  static forbidden(): ApiError {
    return new ApiError(403, 'forbidden', 'Permission required');
  }

  static badRequest(fields: readonly string[]): ApiError {
    return new ApiError(400, 'bad-request', 'Malformed request', undefined, fields);
  }

  /** Unknown, or another gym's - indistinguishable on purpose. */
  static notFound(): ApiError {
    return new ApiError(404, 'not-found', 'Not found');
  }

  /** A rule refused the request; `slug` names which. */
  static conflict(slug: string, title: string, extra: Record<string, unknown> = {}): ApiError {
    return new ApiError(409, slug, title, undefined, [], extra);
  }

  static unprocessable(slug: string, title: string): ApiError {
    return new ApiError(422, slug, title);
  }

  /** The If-Match version is stale: someone changed it first (research R-311). */
  static preconditionFailed(): ApiError {
    return new ApiError(412, 'version-mismatch', 'Changed since it was read');
  }

  static preconditionRequired(): ApiError {
    return new ApiError(428, 'if-match-required', 'If-Match is required');
  }

  /** Rate limited (FR-007). `retryAfterS` is also sent as `Retry-After`. */
  static tooManyRequests(retryAfterS: number): ApiError {
    return new ApiError(429, 'rate-limited', 'Too many requests', undefined, [], {}, retryAfterS);
  }

  /** Gone for good: one answer for unknown, expired and lapsed (R-611). */
  static gone(slug: string, title: string): ApiError {
    return new ApiError(410, slug, title);
  }

  static dependencyUnavailable(): ApiError {
    return new ApiError(503, 'dependency-unavailable', 'A required service is unavailable', 'Safe to retry.');
  }
}
