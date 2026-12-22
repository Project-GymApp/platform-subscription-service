import { ApiError } from './errors/api-error';

export function ifMatch(header: string | undefined): number {
  if (header === undefined) throw ApiError.preconditionRequired();
  const m = /^(?:W\/)?"?(\d{1,9})"?$/.exec(header.trim());
  if (!m) throw ApiError.preconditionFailed();
  return Number(m[1]);
}

export const etag = (version: number): string => `"${version}"`;
