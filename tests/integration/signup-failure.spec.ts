import { asOwner } from '../support/db';
import { plan, signupBody, tokenFor } from '../support/fixtures';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

describe('sign-up failure', () => {
  let svc: RunningService;
  let planId: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    planId = (await plan(svc)).id;
  });
  afterAll(() => svc.stop());

  async function confirmed(over: Record<string, unknown> = {}) {
    const body = signupBody(planId, over);
    await svc.call('POST', '/public/v1/signups', undefined, body);
    const token = await tokenFor(svc, body.owner.email.toLowerCase());
    return { body, token };
  }

  it('a code taken between submit and confirm fails SLUG_TAKEN and mails the owner once', async () => {
    const { body, token } = await confirmed();
    svc.peers.reserved.add(body.slug);
    await svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
    const status = await waitFor(async () => {
      const r = await svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
      return r.body?.status === 'FAILED' ? 'FAILED' : undefined;
    });
    expect(status).toBe('FAILED');
    const [row] = await asOwner<{ state: string; failure_reason: string }>('SELECT state, failure_reason FROM sign_ups WHERE slug = $1', [body.slug]);
    expect(row).toEqual({ state: 'FAILED', failure_reason: 'SLUG_TAKEN' });
    const failed = await waitFor(async () => svc.published.filter((p) => p.body.payload?.type === 'SIGNUP_FAILED' && p.body.payload?.to === body.owner.email.toLowerCase()));
    expect(failed).toHaveLength(1);
    expect(svc.peers.gyms.has(body.slug)).toBe(false);
    // Nothing deleted, and the code is free of this sign-up's hold.
    expect(await asOwner('SELECT 1 FROM sign_ups WHERE slug = $1', [body.slug])).toHaveLength(1);
  });

  it('a 422 from Organization fails INVALID_SETTINGS', async () => {
    const { body, token } = await confirmed();
    svc.peers.refuse.set('POST /internal/v1/tenants', 422);
    await svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
    const reason = await waitFor(async () => (await asOwner<{ failure_reason: string | null }>('SELECT failure_reason FROM sign_ups WHERE slug = $1', [body.slug]))[0].failure_reason);
    expect(reason).toBe('INVALID_SETTINGS');
  });

  it('a refusal at a later step fails REFUSED and leaves what exists', async () => {
    const { body, token } = await confirmed();
    svc.peers.refuse.set('POST *people', 400);
    await svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
    const reason = await waitFor(async () => (await asOwner<{ failure_reason: string | null }>('SELECT failure_reason FROM sign_ups WHERE slug = $1', [body.slug]))[0].failure_reason);
    svc.peers.refuse.delete('POST *people');
    expect(reason).toBe('REFUSED');
    expect(svc.peers.gyms.has(body.slug)).toBe(true); // nothing deleted
  });
});
