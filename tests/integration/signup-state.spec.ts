import { asOwner } from '../support/db';
import { email, plan, signupBody, tokenFor } from '../support/fixtures';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';
import { SignupSweeper } from '../../src/signups/signup.sweeper';

describe('reading how a sign-up is going (015)', () => {
  let svc: RunningService;
  let planId: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    planId = (await plan(svc)).id;
  });
  afterAll(() => svc.stop());

  const pending = async () => {
    const body = signupBody(planId);
    const { correction } = (await svc.call('POST', '/public/v1/signups', undefined, body)).body;
    return { ...body, correction: correction as string, token: await tokenFor(svc, body.owner.email) };
  };
  const state = (token: string) => svc.call('POST', '/public/v1/signups/state', undefined, { token });
  const confirm = (token: string) => svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
  const rowOf = (slug: string) => asOwner('SELECT * FROM sign_ups WHERE slug = $1', [slug]);
  const reach = (token: string, status: string) => waitFor(async () => (await state(token)).body?.status === status);

  /** Twenty readings answer the same and leave the row, and the other services, as they were. */
  async function readsWithoutEffect({ slug, token, gymName }: { slug: string; token: string; gymName: string }, status: string) {
    const row = await rowOf(slug);
    const asked = svc.peers.calls.length;
    const answers = await Promise.all(Array.from({ length: 20 }, () => state(token)));
    for (const a of answers) expect([a.status, a.body]).toEqual([200, { status, gymName }]);
    expect(await rowOf(slug)).toEqual(row);
    expect(svc.peers.calls).toHaveLength(asked);
  }

  it('changes nothing while it waits, once it is done and once it has failed', async () => {
    const signup = await pending();
    await readsWithoutEffect(signup, 'PENDING');
    expect(svc.peers.gyms.has(signup.slug)).toBe(false);
    await confirm(signup.token);
    expect(await reach(signup.token, 'DONE')).toBe(true);
    await readsWithoutEffect(signup, 'DONE');

    const taken = await pending();
    svc.peers.reserved.add(taken.slug);
    await confirm(taken.token);
    expect(await reach(taken.token, 'FAILED')).toBe(true);
    await readsWithoutEffect(taken, 'FAILED');
  });

  it('says it is being set up while a service does not answer', async () => {
    const signup = await pending();
    svc.peers.down.add('organization');
    try {
      await confirm(signup.token);
      expect((await state(signup.token)).body).toEqual({ status: 'SETTING_UP', gymName: signup.gymName });
    } finally {
      svc.peers.down.delete('organization');
    }
  });

  it('is one 410 for an expired, lapsed, replaced or unknown link, and lapses none', async () => {
    const [expired, lapsed, replaced] = [await pending(), await pending(), await pending()];
    const expire = (slug: string) => asOwner(`UPDATE sign_ups SET expires_at = now() - interval '1 minute' WHERE slug = $1`, [slug]);
    await expire(lapsed.slug);
    await svc.core.get(SignupSweeper, { strict: false }).sweep();
    await expire(expired.slug);
    await svc.call('POST', '/public/v1/signups/correction', undefined, { correction: replaced.correction, email: email() });
    const answers = await Promise.all([expired.token, lapsed.token, replaced.token, 'u'.repeat(43)].map(state));
    expect(answers.map((a) => a.status)).toEqual([410, 410, 410, 410]);
    expect(new Set(answers.map((a) => a.text.replace(/"traceId":"[^"]*"/, ''))).size).toBe(1);
    expect(await asOwner('SELECT state FROM sign_ups WHERE slug = $1', [expired.slug])).toEqual([{ state: 'PENDING' }]);
  });
});
