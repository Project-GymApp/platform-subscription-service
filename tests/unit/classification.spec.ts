import { ApiError } from '../../src/common/errors/api-error';
import { RateLimitService } from '../../src/rate-limit/rate-limit.service';
import { SignupSteps } from '../../src/signups/signup-steps.service';

/** The sign-up failure classification and the public read window: pure rules, no database. */
const worker = (() => {
  const w = Object.create(SignupSteps.prototype) as Record<string, unknown>;
  w.metrics = { step: jest.fn() };
  w.log = { warn: jest.fn() };
  return w as unknown as { classify(step: string, a: { outcome: string; status: number; body: Record<string, unknown> }, createGym: boolean): unknown };
})();

const answer = (outcome: string, status: number, body: Record<string, unknown> = {}) => ({ outcome, status, body });

describe('sign-up classification', () => {
  it('transient waits, whatever the step', () => {
    expect(worker.classify('create-owner', answer('transient', 503), false)).toEqual({ kind: 'wait' });
    expect(worker.classify('create-gym', answer('transient', 0), true)).toEqual({ kind: 'wait' });
  });

  it('create-gym: 409 is SLUG_TAKEN, 400 and 422 are INVALID_SETTINGS', () => {
    expect(worker.classify('create-gym', answer('refused', 409), true)).toEqual({ kind: 'failed', reason: 'SLUG_TAKEN' });
    expect(worker.classify('create-gym', answer('refused', 422), true)).toEqual({ kind: 'failed', reason: 'INVALID_SETTINGS' });
    expect(worker.classify('create-gym', answer('refused', 400), true)).toEqual({ kind: 'failed', reason: 'INVALID_SETTINGS' });
  });

  it('any other refusal is REFUSED, and the same 409 at a later step is not SLUG_TAKEN', () => {
    expect(worker.classify('create-gym', answer('refused', 403), true)).toEqual({ kind: 'failed', reason: 'REFUSED' });
    expect(worker.classify('create-owner', answer('refused', 409), false)).toEqual({ kind: 'failed', reason: 'REFUSED' });
    expect(worker.classify('complete-gym', answer('refused', 422, { type: 'https://virtue.app/errors/subscription-missing' }), false)).toEqual({ kind: 'failed', reason: 'REFUSED' });
  });
});

describe('public read window', () => {
  const limits = new RateLimitService({ get: (k: string) => (k === 'RATE_LIMIT_KEY' ? 'k'.repeat(16) : 10) } as never);
  const T0 = 1_700_000_000_000;

  it('allows 300 an hour per source, then 429 with the time left', () => {
    for (let i = 0; i < 300; i++) limits.checkRead('203.0.113.7', T0 + i);
    let refused: ApiError | undefined;
    try {
      limits.checkRead('203.0.113.7', T0 + 1000);
    } catch (e) {
      refused = e as ApiError;
    }
    expect(refused?.status).toBe(429);
    expect(refused?.retryAfterS).toBe(3599);
    limits.checkRead('203.0.113.8', T0 + 1000); // another source is unaffected
  });

  it('the window slides: an hour later the source is allowed again', () => {
    limits.checkRead('203.0.113.7', T0 + 3_600_001);
  });

  it('hashes are stable, case and space insensitive, and name nobody', () => {
    expect(limits.hash(' Ana@Norte.co ')).toBe(limits.hash('ana@norte.co'));
    expect(limits.hash('ana@norte.co')).toMatch(/^[0-9a-f]{64}$/);
    expect(limits.hash('ana@norte.co')).not.toContain('ana');
  });
});
