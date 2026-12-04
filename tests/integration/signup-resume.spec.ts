import { asOwner } from '../support/db';
import { plan, signupBody, tokenFor } from '../support/fixtures';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';
import type { Peer } from '../support/peers';

/** Each peer down in turn: the sign-up waits where it is, then finishes with one of everything. */
describe('sign-up resume (SC-003)', () => {
  let svc: RunningService;
  let planId: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    planId = (await plan(svc)).id;
  });
  afterAll(() => svc.stop());

  const cases: Array<[string, Peer, string]> = [
    ['create gym', 'organization', 'NONE'],
    ['create owner', 'people', 'TENANT_CREATED'],
    ['create access', 'auth', 'OWNER_CREATED'],
  ];

  it.each(cases)('%s: %s down waits at %s and resumes', async (_name, peer, step) => {
    const body = signupBody(planId);
    await svc.call('POST', '/public/v1/signups', undefined, body);
    const token = await tokenFor(svc, body.owner.email.toLowerCase());
    svc.peers.down.add(peer);
    await svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
    const waiting = await waitFor(async () => {
      const [r] = await asOwner<{ state: string; step: string; attempts: number }>('SELECT state, step, attempts FROM sign_ups WHERE slug = $1', [body.slug]);
      return r.attempts >= 1 ? r : undefined;
    });
    expect(waiting).toMatchObject({ state: 'SETTING_UP', step });

    svc.peers.down.delete(peer);
    // Backoff is 5 s; make it due now, as an operator's resume does.
    await asOwner(`UPDATE sign_ups SET next_attempt_at = now() WHERE slug = $1`, [body.slug]);
    const done = await waitFor(async () => (await svc.call('POST', '/public/v1/signups/confirm', undefined, { token })).body?.status === 'DONE', 20_000);
    expect(done).toBe(true);
    const tenantId = svc.peers.gyms.get(body.slug)!;
    expect(svc.peers.callsTo('organization', 'POST', '/internal/v1/tenants').filter((c) => c.body.slug === body.slug).length).toBeGreaterThanOrEqual(1);
    expect(svc.peers.people.has(tenantId)).toBe(true);
    expect(svc.peers.access.has(tenantId)).toBe(true);
    expect(await asOwner('SELECT 1 FROM subscriptions WHERE tenant_id = $1', [tenantId])).toHaveLength(1);
  });

  it('a stuck sign-up shows in the operator list and resumes on request', async () => {
    const body = signupBody(planId);
    await svc.call('POST', '/public/v1/signups', undefined, body);
    const token = await tokenFor(svc, body.owner.email.toLowerCase());
    svc.peers.down.add('organization');
    await svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
    await waitFor(async () => (await asOwner<{ attempts: number }>('SELECT attempts FROM sign_ups WHERE slug = $1', [body.slug]))[0].attempts >= 1);
    await asOwner(`UPDATE sign_ups SET updated_at = now() - interval '1 hour' WHERE slug = $1`, [body.slug]);
    const list = await svc.op('GET', '/operator/v1/signups?stuck=true');
    const mine = list.body.items.find((i: { slug: string }) => i.slug === body.slug);
    expect(mine).toMatchObject({ state: 'SETTING_UP', stuck: true });
    expect(JSON.stringify(list.body)).not.toMatch(/confirmation|hash/i);

    svc.peers.down.delete('organization');
    const resumed = await svc.op('POST', `/operator/v1/signups/${mine.id}/resume`);
    expect(resumed.status).toBe(200);
    expect(await waitFor(async () => svc.peers.gyms.has(body.slug))).toBe(true);
  });
});
