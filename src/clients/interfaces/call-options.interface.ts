export interface CallOptions {
  readonly dependency: string;
  readonly timeoutMs: number;
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly headers: Record<string, string>;
  readonly body?: unknown;
}
