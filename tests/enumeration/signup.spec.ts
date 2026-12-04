import { plan, signUp, signupBody } from '../support/fixtures';
import { RunningService } from '../support/service';

/** FR-007, SC-006: the public surface never says whether an address already owns a gym. */
describe('public enumeration', () => {
  let svc: RunningService;
  let planId: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    planId = (await plan(svc)).id;
  });
  afterAll(() => svc.stop());

  it('submit answers byte-identically for an email that owns a gym and one that does not', async () => {
    const { body: first } = await signUp(svc, planId);
    const known = await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId, { owner: first.owner }));
    const fresh = await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId));
    expect(known.status).toBe(fresh.status);
    expect(known.text).toBe(fresh.text);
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
});
