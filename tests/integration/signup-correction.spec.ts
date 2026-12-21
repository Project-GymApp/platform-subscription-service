import { asOwner } from '../support/db';
import { email, plan, signUp, signupBody, tokenFor } from '../support/fixtures';
import { PRIVACY, RunningService, TERMS } from '../support/service';
import { SignupSweeper } from '../../src/signups/signup.sweeper';

describe("correcting a sign-up's email (015)", () => {
  let svc: RunningService;
  let planId: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    planId = (await plan(svc)).id;
  });
  afterAll(() => svc.stop());

  const submit = async (on = svc, id = planId) => {
    const body = signupBody(id);
    const res = await on.call('POST', '/public/v1/signups', undefined, body);
    expect(res.status).toBe(202);
    return { body, correction: res.body.correction as string, expiresAt: res.body.expiresAt as string };
  };
  const correct = (correction: string, to?: string, on = svc) => on.call('POST', '/public/v1/signups/correction', undefined, { correction, ...(to ? { email: to } : {}) });
  const confirm = (token: string) => svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
  const row = async (slug: string) =>
    (await asOwner<Record<string, unknown>>('SELECT state, owner_email, correction_hash, terms_version, privacy_version, expires_at, created_at, source_hash FROM sign_ups WHERE slug = $1', [slug]))[0];

  it('a new address gets a new link, the old one stops working, and the time left does not move', async () => {
    const { body, correction, expiresAt } = await submit();
    const old = await tokenFor(svc, body.owner.email);
    const before = await row(body.slug);
    expect(before).toMatchObject({ terms_version: TERMS, privacy_version: PRIVACY });
    expect(before.correction_hash).not.toBe(correction);

    const right = email();
    const res = await correct(correction, `  ${right.toUpperCase()} `);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ status: 'CONFIRMATION_SENT', expiresAt });
    expect(await row(body.slug)).toEqual({ ...before, owner_email: right });
    const again = await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId, { slug: body.slug }));
    expect(again.status).toBe(409); // still held

    expect((await confirm(old)).status).toBe(410);
    expect((await confirm(await tokenFor(svc, right))).body).toEqual({ status: 'SETTING_UP' });
  });

  it('without an address, the message goes again to the one it has', async () => {
    const { body, correction } = await submit();
    const first = await tokenFor(svc, body.owner.email);
    expect((await correct(correction)).status).toBe(202);
    const second = await tokenFor(svc, body.owner.email, first);
    expect((await confirm(first)).status).toBe(410);
    expect((await confirm(second)).status).toBe(200);
  });

  it('is one 410 once confirmed, expired, lapsed or unknown', async () => {
    const { correction: done } = await (async () => {
      const s = await submit();
      await confirm(await tokenFor(svc, s.body.owner.email));
      return s;
    })();
    const expired = await submit();
    await asOwner(`UPDATE sign_ups SET expires_at = now() - interval '1 minute' WHERE slug = $1`, [expired.body.slug]);
    const answers = [await correct(done, email()), await correct(expired.correction, email()), await correct('x'.repeat(43), email())];
    await svc.core.get(SignupSweeper, { strict: false }).sweep();
    expect(await row(expired.body.slug)).toMatchObject({ state: 'LAPSED', owner_email: null, correction_hash: null });
    answers.push(await correct(expired.correction, email()));
    expect(answers.map((a) => a.status)).toEqual([410, 410, 410, 410]);
    expect(new Set(answers.map((a) => a.text.replace(/"traceId":"[^"]*"/, ''))).size).toBe(1);
    expect(answers[0].body.type).toBe('https://virtue.app/errors/correction-closed');
  });

  it('refuses a malformed address and changes nothing', async () => {
    const { body, correction } = await submit();
    const before = await row(body.slug);
    expect((await correct(correction, 'nope')).status).toBe(400);
    expect(await row(body.slug)).toEqual(before);
  });

  it('counts messages, by signing up or correcting, for each address and each source', async () => {
    const limited = await RunningService.start({ SIGNUPS_PER_SOURCE_HOUR: '4', SIGNUPS_PER_EMAIL_HOUR: '2' });
    try {
      const id = (await plan(limited)).id;
      await asOwner('DELETE FROM sign_up_messages');
      const { body, correction } = await submit(limited, id);
      expect((await correct(correction, undefined, limited)).status).toBe(202);
      const third = await correct(correction, body.owner.email, limited);
      expect(third.status).toBe(429);
      expect(Number(third.retryAfter)).toBeGreaterThan(0);
      // Another address is still possible, until the source has asked for four.
      expect((await correct(correction, email(), limited)).status).toBe(202);
      expect((await correct(correction, email(), limited)).status).toBe(202);
      expect((await correct(correction, email(), limited)).status).toBe(429);
      expect((await limited.call('POST', '/public/v1/signups', undefined, signupBody(id))).status).toBe(429);
    } finally {
      await limited.stop();
    }
  });

  it('a finished sign-up keeps which texts were accepted', async () => {
    const { body } = await signUp(svc, planId);
    expect(await row(body.slug)).toMatchObject({ state: 'DONE', terms_version: TERMS, privacy_version: PRIVACY });
  });
});
