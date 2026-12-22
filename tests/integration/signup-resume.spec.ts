import { randomUUID } from 'node:crypto';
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

  describe('the console sees what needs attention (015 FR-031, FR-032)', () => {
    const operatorId = randomUUID();
    const ask = (method: string, path: string) => svc.console(method, `/operator/v1/signups${path}`, undefined, { operatorId });
    const attention = async () => {
      const [summary, list] = [await ask('GET', '/summary'), await ask('GET', '?attention=true&limit=200')];
      expect(list.body.items).toHaveLength(summary.body.needAttention);
      expect(list.body.items.every((i: { needsAttention: boolean }) => i.needsAttention)).toBe(true);
      return list.body.items.map((i: { slug: string }) => i.slug) as string[];
    };

    /** One that Organization refuses, or that waits for it. */
    async function stopped(how: 'refused' | 'waiting') {
      const body = signupBody(planId);
      await svc.call('POST', '/public/v1/signups', undefined, body);
      const token = await tokenFor(svc, body.owner.email.toLowerCase());
      if (how === 'refused') svc.peers.reserved.add(body.slug);
      else svc.peers.down.add('organization');
      await svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
      const row = await waitFor(async () => {
        const [r] = await asOwner<{ id: string; state: string; attempts: number }>('SELECT id, state, attempts FROM sign_ups WHERE slug = $1', [body.slug]);
        return r.state === 'FAILED' || r.attempts >= 1 ? r : undefined;
      });
      return { ...body, id: row!.id };
    }

    it('counts and lists the stuck ones and those failed in the last 30 days, and no other', async () => {
      const [failed, old, waiting] = [await stopped('refused'), await stopped('refused'), await stopped('waiting')];
      await asOwner("UPDATE sign_ups SET updated_at = now() - interval '31 days' WHERE id = $1", [old.id]);
      let slugs = await attention();
      expect(slugs).toContain(failed.slug);
      expect(slugs).not.toContain(old.slug);
      expect(slugs).not.toContain(waiting.slug); // still trying
      await asOwner("UPDATE sign_ups SET updated_at = now() - interval '1 hour' WHERE id = $1", [waiting.id]);
      slugs = await attention();
      expect(slugs).toContain(waiting.slug);
      svc.peers.down.delete('organization');
    });

    it('resuming records who, the step and the reason, without the owner, and once per resume', async () => {
      const { id, slug, owner } = await stopped('refused');
      svc.peers.reserved.delete(slug);
      const resumed = await ask('POST', `/${id}/resume`);
      expect(resumed).toMatchObject({ status: 200, body: { state: 'SETTING_UP', needsAttention: false, attempts: 0 } });
      const done = await waitFor(async () => {
        const { body } = await ask('GET', `/${id}`);
        return body.state === 'DONE' ? body : undefined;
      }, 20_000);
      expect(done.tenantId).toBe(svc.peers.gyms.get(slug));
      expect(done).not.toHaveProperty('owner');
      expect(done.actions).toEqual([{ kind: 'RESUMED', detail: { step: 'NONE', reason: 'SLUG_TAKEN' }, actor: { type: 'OPERATOR', id: operatorId }, occurredAt: expect.any(String) }]);
      const kept = JSON.stringify(await asOwner('SELECT * FROM operator_actions WHERE subject_id = $1', [id]));
      for (const value of [owner.email, owner.firstName, owner.documentNumber]) expect(kept.toLowerCase()).not.toContain(value.toLowerCase());

      const again = await ask('POST', `/${id}/resume`);
      expect([again.status, again.body.type]).toEqual([409, expect.stringContaining('not-resumable')]);
      expect((await ask('GET', `/${id}`)).body.actions).toHaveLength(1);
    });

    it('a failed one whose short code was taken since cannot go on, and nothing is recorded', async () => {
      const { id, slug } = await stopped('refused');
      svc.peers.reserved.delete(slug);
      const other = signupBody(planId, { slug });
      expect((await svc.call('POST', '/public/v1/signups', undefined, other)).status).toBe(202);
      const answer = await ask('POST', `/${id}/resume`);
      expect([answer.status, answer.body.type]).toEqual([409, expect.stringContaining('slug-taken')]);
      expect((await ask('GET', `/${id}`)).body).toMatchObject({ state: 'FAILED', actions: [] });
    });
  });
});
