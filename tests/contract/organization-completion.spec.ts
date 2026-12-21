import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { asOwner } from '../support/db';
import { plan, signupBody, tokenFor } from '../support/fixtures';
import { SUBSCRIPTION_MISSING } from '../support/peers';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

/**
 * Both sides of completing a gym test the same body: Organization refuses to complete a gym without an active
 * subscription with `422 subscription-missing`. The stand-in used by every other suite here
 * answers exactly that, and this service treats it as a refusal of the sign-up, never as something to retry.
 */
const ORG = process.env.ORGANIZATION_REPO ?? resolve(__dirname, '..', '..', '..', 'organization-service');
const JAVA = join(ORG, 'src', 'main', 'java', 'com', 'virtue', 'organization');

describe('contract: C28 refusal without a subscription', () => {
  it("the stand-in's body is the one Organization sends", () => {
    expect(existsSync(JAVA)).toBe(true); // a missing repository fails; it never skips
    const types = readFileSync(join(JAVA, 'api', 'error', 'ErrorTypes.java'), 'utf8');
    const base = /BASE = "([^"]+)"/.exec(types)![1];
    const slug = /SUBSCRIPTION_MISSING = URI\.create\(BASE \+ "([^"]+)"\)/.exec(types)![1];
    const refusal = readFileSync(join(JAVA, 'domain', 'DomainException.java'), 'utf8');
    const [, title, detail] = /subscriptionMissing\(\)[\s\S]*?SUBSCRIPTION_MISSING,\s*"([^"]+)",\s*"([^"]+)"/.exec(refusal)!;
    expect(SUBSCRIPTION_MISSING).toEqual({ type: base + slug, title, status: 422, detail });
  });

  describe('as this service sees it', () => {
    let svc: RunningService;
    let planId: string;
    beforeAll(async () => {
      svc = await RunningService.start();
      planId = (await plan(svc)).id;
    });
    afterAll(() => svc.stop());

    it('fails the sign-up REFUSED, deletes nothing, and does not retry', async () => {
      const body = signupBody(planId);
      await svc.call('POST', '/public/v1/signups', undefined, body);
      const token = await tokenFor(svc, body.owner.email.toLowerCase());
      // The stand-in learns the gym's id when it is created; refuse every completion from then on.
      svc.peers.gyms.set = new Proxy(svc.peers.gyms.set, {
        apply: (target, self, args: [string, string]) => {
          svc.peers.unsubscribed.add(args[1]);
          return Reflect.apply(target, self, args);
        },
      });
      await svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
      const [row] = await waitFor(async () => {
        const r = await asOwner<{ state: string; failure_reason: string | null; tenant_id: string }>(
          'SELECT state, failure_reason, tenant_id FROM sign_ups WHERE slug = $1', [body.slug]);
        return r[0]?.state === 'FAILED' ? r : undefined;
      }) ?? [];
      expect(row).toMatchObject({ state: 'FAILED', failure_reason: 'REFUSED' });
      expect(svc.peers.complete.has(row.tenant_id)).toBe(false);
      expect(await asOwner('SELECT 1 FROM subscriptions WHERE tenant_id = $1', [row.tenant_id])).toHaveLength(1);
      expect(svc.peers.callsTo('organization', 'POST', '/complete').filter((c) => c.path.includes(row.tenant_id))).toHaveLength(1);
    });
  });
});
