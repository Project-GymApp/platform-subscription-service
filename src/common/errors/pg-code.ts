/** The PostgreSQL error code of a failed query (`23505` unique violation), or undefined. */
export const pgCode = (err: unknown): string | undefined => (err as { code?: string })?.code;
