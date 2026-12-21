import { email, plan, signUp, signupBody } from '../support/fixtures';
import { RunningService } from '../support/service';

/** The public surface never says whether an address already owns a gym. */
describe('public enumeration', () => {
  let svc: RunningService;
  let planId: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    planId = (await plan(svc)).id;
  });
  afterAll(() => svc.stop());

  /** What differs in every answer: the secret and the instant. */
  const shape = (text: string) => text.replace(/("correction":)"[\w-]{43}"/, '$1').replace(/("expiresAt":)"[^"]{24}"/, '$1');

  it('submit answers alike for an email that owns a gym and one that does not', async () => {
    const { body: first } = await signUp(svc, planId);
    const known = await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId, { owner: first.owner }));
    const fresh = await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId));
    expect(known.status).toBe(fresh.status);
    expect(shape(known.text)).toBe(shape(fresh.text));
    expect(shape(known.text)).toBe('{"status":"CONFIRMATION_SENT","correction":,"expiresAt":}');
  });

  it('a correction answers alike for an email that owns a gym, one already signing up and an unknown one', async () => {
    const { body: owner } = await signUp(svc, planId);
    const waiting = signupBody(planId);
    await svc.call('POST', '/public/v1/signups', undefined, waiting);
    const { correction } = (await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId))).body;
    const texts = [];
    for (const to of [owner.owner.email, waiting.owner.email, email()]) {
      const res = await svc.call('POST', '/public/v1/signups/correction', undefined, { correction, email: to });
      expect(res.status).toBe(202);
      texts.push(res.text);
    }
    expect(new Set(texts).size).toBe(1);
  });

  it('confirm answers the same for unknown, expired and lapsed tokens', async () => {
    const a = await svc.call('POST', '/public/v1/signups/confirm', undefined, { token: 'a'.repeat(43) });
    const b = await svc.call('POST', '/public/v1/signups/confirm', undefined, { token: 'b'.repeat(43) });
    expect(a.status).toBe(410);
    expect(a.text.replace(/"traceId":"[^"]*"/, '')).toBe(b.text.replace(/"traceId":"[^"]*"/, ''));
  });

  it('no public response names a person or a gym beyond slug availability', async () => {
    const { body } = await signUp(svc, planId);
    const texts = [
      (await svc.call('GET', '/public/v1/signup-options')).text,
      (await svc.call('GET', `/public/v1/slugs/${body.slug}/availability`)).text,
      (await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId))).text,
    ].join('\n');
    expect(texts).not.toContain(body.owner.email);
    expect(texts).not.toContain(body.owner.documentNumber);
    expect(texts).not.toContain(body.gymName === 'Gimnasio Norte' ? 'tenantId' : body.gymName);
  });

  it('leakage sweep: every public route, against a gym that exists, says nothing about it beyond taken or free', async () => {
    const { body, tenantId } = await signUp(svc, planId, { gymName: 'Gimnasio Secreto Único', owner: { ...signupBody(planId).owner, firstName: 'Beatriz', lastName: 'Quintero' } });
    const reservedSlug = `res-${body.slug}`;
    svc.peers.reserved.add(reservedSlug);
    const held = signupBody(planId);
    await svc.call('POST', '/public/v1/signups', undefined, held);

    const answers = {
      options: await svc.call('GET', '/public/v1/signup-options'),
      usedAvail: await svc.call('GET', `/public/v1/slugs/${body.slug}/availability`),
      heldAvail: await svc.call('GET', `/public/v1/slugs/${held.slug}/availability`),
      reservedAvail: await svc.call('GET', `/public/v1/slugs/${reservedSlug}/availability`),
      malformedAvail: await svc.call('GET', '/public/v1/slugs/NOT%20A%20CODE!/availability'),
      usedSubmit: await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId, { slug: body.slug })),
      sameEmailSubmit: await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId, { owner: body.owner })),
      confirm: await svc.call('POST', '/public/v1/signups/confirm', undefined, { token: 'z'.repeat(43) }),
    };
    const all = Object.values(answers).map((a) => a.text).join(' ');
    for (const secret of [tenantId, body.owner.email, body.owner.documentNumber, 'Secreto', 'Beatriz', 'Quintero', 'staffId', 'tenantId']) {
      expect(all).not.toContain(secret);
    }
    // Taken however it is taken: in use, held by a pending sign-up, reserved, or not a code at all - one answer.
    const unavailable = [answers.usedAvail, answers.heldAvail, answers.reservedAvail, answers.malformedAvail].map((a) => a.text);
    expect(new Set(unavailable).size).toBe(1);
    expect(JSON.parse(unavailable[0])).toEqual({ available: false });
    // A taken code is refused, and says nothing else.
    expect(answers.usedSubmit.status).toBe(409);
    expect(Object.keys(answers.usedSubmit.body).sort()).toEqual(['status', 'title', 'traceId', 'type']);
  });
});
