export const pgCode = (err: unknown): string | undefined => (err as { code?: string })?.code;
