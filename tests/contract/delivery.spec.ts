import { asOwner } from '../support/db';
import { plan, signupBody, tokenFor } from '../support/fixtures';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

/** contracts/events.md, *Delivery requests*: both SIGNUP_* envelopes and what the outbox keeps. */
describe('contract: pre-tenant delivery requests (C20)', () => {
  let svc: RunningService;
  let planId: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    planId = (await plan(svc)).id;
  });
  afterAll(() => svc.stop());

  const sealed = (id: string) =>
    waitFor(async () => {
      const [r] = await asOwner<{ payload_encrypted: Buffer | null; published_at: Date | null }>(
        `SELECT payload_encrypted, published_at FROM outbox WHERE kind = 'DELIVERY' AND id = $1`, [id]);
      return r?.published_at ? r : undefined;
    });

  it('SIGNUP_CONFIRMATION: null tenant, SYSTEM, the listed variables, expiry within 24 h, nothing sensitive after the broker confirms', async () => {
    const body = signupBody(planId);
    await svc.call('POST', '/public/v1/signups', undefined, body);
    const to = body.owner.email.toLowerCase();
    const token = await tokenFor(svc, to);
    const msg = svc.published.find((p) => p.body.payload?.capability === token)!;
    expect(msg.exchange).toBe('notification');
    expect(msg.routingKey).toBe('message.send');
    expect(msg.body).toMatchObject({ eventType: 'notification.message.send', eventVersion: 1, tenantId: null, actorType: 'SYSTEM', actorStaffId: null });
    expect(msg.body.eventId).toBe(msg.options.messageId);
    expect(msg.body.payload).toEqual({
      type: 'SIGNUP_CONFIRMATION',
      to,
      variables: { gymName: body.gymName, gymSlug: body.slug, ownerFirstName: 'Ana' },
      capability: token,
      capabilityExpiresAt: expect.any(String),
    });
    expect(Number(msg.options.expiration)).toBeLessThanOrEqual(24 * 3_600_000);
    expect((await sealed(msg.options.messageId))!.payload_encrypted).toBeNull();
    const [row] = await asOwner<{ payload: unknown }>(`SELECT payload FROM outbox WHERE id = $1`, [msg.options.messageId]);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(to);
  });

  it('SIGNUP_FAILED: null tenant, no capability, reason from the closed set, nothing sensitive after the broker confirms', async () => {
    const body = signupBody(planId);
    await svc.call('POST', '/public/v1/signups', undefined, body);
    const to = body.owner.email.toLowerCase();
    const token = await tokenFor(svc, to);
    svc.peers.reserved.add(body.slug);
    await svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
    const msg = (await waitFor(async () => svc.published.find((p) => p.body.payload?.type === 'SIGNUP_FAILED' && p.body.payload?.to === to)))!;
    expect(msg.body).toMatchObject({ eventType: 'notification.message.send', tenantId: null, actorType: 'SYSTEM' });
    expect(msg.body.payload).toEqual({
      type: 'SIGNUP_FAILED',
      to,
      variables: { gymName: body.gymName, gymSlug: body.slug, ownerFirstName: 'Ana', reason: 'SLUG_TAKEN' },
    });
    expect(Number(msg.options.expiration)).toBeLessThanOrEqual(24 * 3_600_000);
    expect((await sealed(msg.options.messageId))!.payload_encrypted).toBeNull();
  });
});
