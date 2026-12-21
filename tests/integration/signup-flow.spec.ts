import { asOwner } from '../support/db';
import { plan, signUp, signupBody, tokenFor } from '../support/fixtures';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

describe('sign-up flow (US1)', () => {
  let svc: RunningService;
  let planId: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    planId = (await plan(svc)).id;
  });
  afterAll(() => svc.stop());

  it('submit holds the code, sends one encrypted confirmation and calls no stand-in', async () => {
    const before = svc.peers.calls.filter((c) => c.method !== 'GET').length;
    const body = signupBody(planId);
    const res = await svc.call('POST', '/public/v1/signups', undefined, body);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ status: 'CONFIRMATION_SENT', correction: expect.stringMatching(/^[\w-]{43}$/), expiresAt: expect.any(String) });
    expect(svc.peers.calls.filter((c) => c.method !== 'GET')).toHaveLength(before);
    expect(svc.peers.gyms.has(body.slug)).toBe(false);

    const rows = await asOwner<{ state: string; confirmation_hash: string }>('SELECT state, confirmation_hash FROM sign_ups WHERE slug = $1', [body.slug]);
    expect(rows).toHaveLength(1);
    expect(rows[0].state).toBe('PENDING');

    const token = await tokenFor(svc, body.owner.email.toLowerCase());
    expect(rows[0].confirmation_hash).not.toBe(token); // only a hash is stored
    const mail = svc.published.find((p) => p.body.payload?.capability === token)!;
    expect(mail.body.tenantId).toBeNull();
    expect(mail.body.actorType).toBe('SYSTEM');
    expect(mail.body.payload.variables).toEqual({ gymName: body.gymName, gymSlug: body.slug, ownerFirstName: 'Ana' });
    expect(Number(mail.options.expiration)).toBeLessThanOrEqual(24 * 3_600_000);

    // The relay nulls the sealed payload once the broker confirms.
    const sealed = await waitFor(async () => {
      const [r] = await asOwner<{ payload_encrypted: Buffer | null; published_at: Date | null }>(
        `SELECT payload_encrypted, published_at FROM outbox WHERE kind = 'DELIVERY' AND id = $1`, [mail.options.messageId]);
      return r?.published_at ? r : undefined;
    });
    expect(sealed!.payload_encrypted).toBeNull();
  });

  it('the same code is refused while held', async () => {
    const body = signupBody(planId);
    expect((await svc.call('POST', '/public/v1/signups', undefined, body)).status).toBe(202);
    const again = await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId, { slug: body.slug.toUpperCase() }));
    expect(again.status).toBe(409);
    expect((await svc.call('GET', `/public/v1/slugs/${body.slug}/availability`)).body).toEqual({ available: false });
  });

  it('confirm sets the gym up through the five steps and is idempotent', async () => {
    const { body, token, tenantId } = await signUp(svc, planId);
    expect(tenantId).toBeDefined();
    expect(svc.peers.complete.has(tenantId)).toBe(true);
    expect(svc.peers.people.get(tenantId)?.email).toBe(body.owner.email.toLowerCase());
    expect(svc.peers.access.has(tenantId)).toBe(true);
    expect(svc.peers.callsTo('organization', 'POST', '/internal/v1/tenants').filter((c) => c.body.slug === body.slug)).toHaveLength(1);

    const subs = await asOwner<{ plan_id: string; period: string; state: string }>('SELECT plan_id, period, state FROM subscriptions WHERE tenant_id = $1', [tenantId]);
    expect(subs).toEqual([{ plan_id: planId, period: 'MONTHLY', state: 'ACTIVE' }]);
    const again = await svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
    expect(again).toMatchObject({ status: 200, body: { status: 'DONE' } });
    expect(await asOwner('SELECT 1 FROM subscriptions WHERE tenant_id = $1', [tenantId])).toHaveLength(1);

    // Personal data dropped once done.
    const [row] = await asOwner<{ owner_email: string | null }>('SELECT owner_email FROM sign_ups WHERE slug = $1', [body.slug]);
    expect(row.owner_email).toBeNull();
    const event = svc.published.find((p) => p.routingKey === 'subscription.activated' && p.body.tenantId === tenantId);
    expect(event).toBeDefined();
  });

  it('an unknown token is gone', async () => {
    const res = await svc.call('POST', '/public/v1/signups/confirm', undefined, { token: 'x'.repeat(43) });
    expect(res.status).toBe(410);
  });
});
