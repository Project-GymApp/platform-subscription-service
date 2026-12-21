import { randomUUID } from 'node:crypto';
import { asOwner } from '../support/db';
import { plan, signupBody, email, setOffered } from '../support/fixtures';
import { PRIVACY, RunningService, TERMS } from '../support/service';

describe('public sign-up surface', () => {
  let svc: RunningService;
  let planId: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    planId = (await plan(svc, { entitlements: undefined })).id;
  });
  afterAll(() => svc.stop());

  it('options: offered plans only, no entitlements, current texts, read again on each visit', async () => {
    const hidden = await plan(svc);
    await setOffered(svc, hidden.id, 'withdraw');
    const { status, body, cacheControl } = await svc.call('GET', '/public/v1/signup-options');
    expect(status).toBe(200);
    expect(cacheControl).toBe('no-store');
    expect(body.plans.some((p: { id: string }) => p.id === hidden.id)).toBe(false);
    expect(JSON.stringify(body)).not.toContain('entitlements');
    expect(body.terms).toEqual({ version: TERMS, url: 'https://virtue.test/terms' });
    expect(body.privacy).toEqual({ version: PRIVACY, url: 'https://virtue.test/privacy' });
    expect(body.countrySettings[0]).toMatchObject({ currency: 'COP', timezone: 'America/Bogota' });
  });

  it('availability: free, used, reserved, invalid, and 503 when Organization is down', async () => {
    const b = signupBody(planId);
    expect((await svc.call('GET', `/public/v1/slugs/${b.slug}/availability`)).body).toEqual({ available: true });
    svc.peers.reserved.add(b.slug);
    expect((await svc.call('GET', `/public/v1/slugs/${b.slug}/availability`)).body).toEqual({ available: false });
    expect((await svc.call('GET', '/public/v1/slugs/-bad-/availability')).body).toEqual({ available: false });
    svc.peers.down.add('organization');
    const down = await svc.call('GET', `/public/v1/slugs/${signupBody(planId).slug}/availability`);
    svc.peers.down.delete('organization');
    expect(down.status).toBe(503);
  });

  it('submit validates: stale terms, stale policy, unknown country, bad period, malformed email', async () => {
    expect((await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId, { termsVersion: '1999' }))).status).toBe(422);
    const oldPolicy = await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId, { privacyVersion: '1999' }));
    expect([oldPolicy.status, oldPolicy.body.type]).toEqual([422, 'https://virtue.app/errors/privacy-version-stale']);
    expect((await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId, { currency: 'USD' }))).status).toBe(422);
    expect((await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId, { period: 'WEEKLY' }))).status).toBe(400);
    const b = signupBody(planId);
    expect((await svc.call('POST', '/public/v1/signups', undefined, { ...b, owner: { ...b.owner, email: 'nope' } })).status).toBe(400);
  });

  it('rate limits per source and per email with Retry-After', async () => {
    const limited = await RunningService.start({ SIGNUPS_PER_SOURCE_HOUR: '2', SIGNUPS_PER_EMAIL_HOUR: '1' });
    try {
      const p = (await plan(limited)).id;
      await asOwner(`DELETE FROM sign_up_messages`);
      const e = email();
      const mk = () => signupBody(p, { owner: { ...signupBody(p).owner, email: e } });
      expect((await limited.call('POST', '/public/v1/signups', undefined, mk())).status).toBe(202);
      const second = await limited.call('POST', '/public/v1/signups', undefined, mk());
      expect(second.status).toBe(429);
      expect(Number(second.retryAfter)).toBeGreaterThan(0);
      expect((await limited.call('POST', '/public/v1/signups', undefined, signupBody(p))).status).toBe(202);
      expect((await limited.call('POST', '/public/v1/signups', undefined, signupBody(p))).status).toBe(429);
    } finally {
      await limited.stop();
    }
  });

  it('counts each visitor behind the proxy, and does not believe an address the visitor writes', async () => {
    const limited = await RunningService.start({ SIGNUPS_PER_SOURCE_HOUR: '1' });
    try {
      const p = (await plan(limited)).id;
      const from = async (forwarded: string) =>
        (await limited.call('POST', '/public/v1/signups', undefined, signupBody(p), { 'x-forwarded-for': forwarded })).status;
      const [one, other] = [`2001:db8::${randomUUID().slice(0, 4)}:1`, `2001:db8::${randomUUID().slice(0, 4)}:2`];
      expect(await from(one)).toBe(202);
      expect(await from(other)).toBe(202);
      // What the proxy adds is the last address; the ones before it are the visitor's own words.
      expect(await from(`198.51.100.7, ${one}`)).toBe(429);
    } finally {
      await limited.stop();
    }
  });
});
