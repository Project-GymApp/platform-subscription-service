import { randomUUID } from 'node:crypto';
import { asOwner } from '../support/db';
import { plan, signupBody, tokenFor } from '../support/fixtures';
import { fieldsOfAnswers, operatorChanges } from '../support/openapi';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

/**
 * Every operator route that changes something leaves one record naming who did it (015 FR-032, SC-006), and
 * no operator answer carries data of a gym's people or money (FR-035, SC-007). The routes and the fields come
 * from the document, so a new one fails here until it is accounted for.
 */
describe('contract: what operators do is recorded, and what they see', () => {
  let svc: RunningService;
  let basic: { id: string };
  let pro: { id: string };
  beforeAll(async () => {
    svc = await RunningService.start();
    [basic, pro] = [await plan(svc), await plan(svc)];
  });
  afterAll(() => svc.stop());

  type Answer = { status: number; etag?: string | null };
  type Act = (method: string, path: string, body?: unknown, ifMatch?: string) => Promise<Answer>;

  const planToChange = async () => `/operator/v1/plans/${(await plan(svc)).id}`;
  const subscribed = async () => {
    const tenantId = randomUUID();
    svc.peers.known.add(tenantId);
    const path = `/operator/v1/tenants/${tenantId}/subscription`;
    const { status } = await svc.op('POST', path, { planId: basic.id, period: 'MONTHLY' });
    expect(status).toBe(201);
    return { tenantId, path };
  };
  const failedSignup = async () => {
    const body = signupBody(basic.id);
    await svc.call('POST', '/public/v1/signups', undefined, body);
    const token = await tokenFor(svc, body.owner.email.toLowerCase());
    svc.peers.reserved.add(body.slug);
    await svc.call('POST', '/public/v1/signups/confirm', undefined, { token });
    const id = await waitFor(async () => (await asOwner<{ id: string }>("SELECT id FROM sign_ups WHERE slug = $1 AND state = 'FAILED'", [body.slug]))[0]?.id);
    svc.peers.reserved.delete(body.slug);
    return id!;
  };

  const CHANGES: Record<string, (act: Act) => Promise<Answer>> = {
    'post /operator/v1/plans': (act) => act('POST', '/operator/v1/plans', { name: `Plan ${randomUUID().slice(0, 8)}`, monthlyPrice: '1000.00', yearlyPrice: '10000.00', currency: 'COP' }),
    'patch /operator/v1/plans/{id}': async (act) => act('PATCH', await planToChange(), { description: 'Otra' }, '"1"'),
    'post /operator/v1/plans/{id}/withdraw': async (act) => act('POST', `${await planToChange()}/withdraw`, undefined, '"1"'),
    'post /operator/v1/plans/{id}/offer': async (act) => {
      const path = await planToChange();
      const { etag } = await svc.console('POST', `${path}/withdraw`, undefined, { ifMatch: '"1"' });
      return act('POST', `${path}/offer`, undefined, etag!);
    },
    'post /operator/v1/signups/{id}/resume': async (act) => act('POST', `/operator/v1/signups/${await failedSignup()}/resume`),
    'post /operator/v1/tenants/{tenantId}/subscription': async (act) => {
      const tenantId = randomUUID();
      svc.peers.known.add(tenantId);
      return act('POST', `/operator/v1/tenants/${tenantId}/subscription`, { planId: basic.id, period: 'MONTHLY' });
    },
    'put /operator/v1/tenants/{tenantId}/subscription/plan': async (act) => act('PUT', `${(await subscribed()).path}/plan`, { planId: pro.id, period: 'MONTHLY' }, '"1"'),
    'post /operator/v1/tenants/{tenantId}/subscription/restore': async (act) => {
      const { tenantId, path } = await subscribed();
      await svc.call('POST', '/api/v1/subscription/cancel', await svc.issuer.session(tenantId), { confirm: true });
      const { etag } = await svc.console('GET', path);
      return act('POST', `${path}/restore`, {}, etag!);
    },
  };

  it('every documented route that changes something has a case here', () => {
    expect(operatorChanges()).toEqual(Object.keys(CHANGES).sort());
  });

  it.each(Object.keys(CHANGES))('%s leaves exactly one record', async (route) => {
    // Theirs alone, so whatever names them came from this one call.
    const operatorId = randomUUID();
    const { status } = await CHANGES[route]((method, path, body, ifMatch) => svc.console(method, path, body, { ifMatch, operatorId }));
    expect(status).toBeLessThan(300);
    const rows = await asOwner(
      `SELECT kind FROM operator_actions WHERE operator_id = $1
       UNION ALL SELECT kind FROM subscription_changes WHERE actor_operator_id = $1 AND actor_type = 'OPERATOR'`,
      [operatorId],
    );
    expect(rows).toHaveLength(1);
  });

  it('no answer has a field about clients, staff, sales or payments', () => {
    const about = /client|member|staff|person|sale|payment|charge|invoice|cash|document|birth|phone|email|address|firstName|lastName/i;
    // Only whoever is signing a gym up, while the sign-up still holds it, and the id People gave them.
    expect(fieldsOfAnswers().filter((f) => about.test(f))).toEqual(['documentNumber', 'documentType', 'email', 'firstName', 'lastName', 'staffId']);
  });
});
