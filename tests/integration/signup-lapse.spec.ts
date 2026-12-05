import { asOwner } from '../support/db';
import { plan, signupBody, tokenFor } from '../support/fixtures';
import { RunningService } from '../support/service';
import { SignupSweeper } from '../../src/signups/signup.sweeper';

describe('sign-up lapse', () => {
  let svc: RunningService;
  let planId: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    planId = (await plan(svc)).id;
  });
  afterAll(() => svc.stop());

  it('a pending sign-up past 24 h lapses, drops personal data and frees its code', async () => {
    const body = signupBody(planId);
    await svc.call('POST', '/public/v1/signups', undefined, body);
    const token = await tokenFor(svc, body.owner.email.toLowerCase());
    await asOwner(`UPDATE sign_ups SET expires_at = now() - interval '1 minute' WHERE slug = $1`, [body.slug]);
    await svc.core.get(SignupSweeper, { strict: false }).sweep();
    const [row] = await asOwner<{ state: string; owner_email: string | null; owner_document_number: string | null }>(
      'SELECT state, owner_email, owner_document_number FROM sign_ups WHERE slug = $1', [body.slug]);
    expect(row).toEqual({ state: 'LAPSED', owner_email: null, owner_document_number: null });
    expect((await svc.call('POST', '/public/v1/signups/confirm', undefined, { token })).status).toBe(410);
    expect((await svc.call('POST', '/public/v1/signups', undefined, signupBody(planId, { slug: body.slug }))).status).toBe(202);
  });

  it('an expired token lapses at confirm and answers the same as an unknown one', async () => {
    const body = signupBody(planId);
    await svc.call('POST', '/public/v1/signups', undefined, body);
    const token = await tokenFor(svc, body.owner.email.toLowerCase());
    await asOwner(`UPDATE sign_ups SET expires_at = now() - interval '1 minute' WHERE slug = $1`, [body.slug]);
    const expired = await svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
    const unknown = await svc.call('POST', '/public/v1/signups/confirm', undefined, { token: 'y'.repeat(43) });
    expect(expired.status).toBe(410);
    expect(expired.body.type).toBe(unknown.body.type);
  });
});
