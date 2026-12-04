import { randomUUID } from 'node:crypto';
import { plan, signUp } from '../support/fixtures';
import { RunningService } from '../support/service';

/** contracts/staff-api.md, row by row: shapes, statuses and problem types. */
describe('contract: staff API', () => {
  let svc: RunningService;
  let basic: { id: string; name: string };
  let pro: { id: string; name: string };
  beforeAll(async () => {
    svc = await RunningService.start();
    basic = await plan(svc);
    pro = await plan(svc, { monthlyPrice: '90000.00', yearlyPrice: '900000.00' });
  });
  afterAll(() => svc.stop());

  const problem = (body: { type: string }) => body.type.split('/').pop();

  it('GET returns the documented shape, with offered plans as strings', async () => {
    const { tenantId } = await signUp(svc, basic.id);
    const res = await svc.call('GET', '/api/v1/subscription', await svc.issuer.session(tenantId));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      state: 'ACTIVE',
      plan: { id: basic.id, name: basic.name, description: expect.any(String) },
      period: 'MONTHLY',
      price: { amount: '40000.00', currency: 'COP' },
      since: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      termsVersion: '2026-12-01',
      suspension: 'none',
      offeredPlans: expect.any(Array),
    });
    const offered = (res.body.offeredPlans as Array<Record<string, unknown>>).find((p) => p.id === pro.id)!;
    expect(offered).toEqual({ id: pro.id, name: pro.name, description: expect.any(String), monthlyPrice: '90000.00', yearlyPrice: '900000.00', currency: 'COP' });
  });

  it('GET 404 for a gym with no subscription; 403 without the permission; 401 without a session', async () => {
    const lone = randomUUID();
    expect((await svc.call('GET', '/api/v1/subscription', await svc.issuer.session(lone))).status).toBe(404);
    expect((await svc.call('GET', '/api/v1/subscription', await svc.issuer.session(lone, []))).status).toBe(403);
    expect((await svc.call('GET', '/api/v1/subscription')).status).toBe(401);
  });

  it('a withdrawn plan stays visible to the gym holding it, marked withdrawn, and a withdrawn plan is refused as a target', async () => {
    const { tenantId } = await signUp(svc, basic.id);
    const owner = await svc.issuer.session(tenantId);
    await svc.op('POST', `/operator/v1/plans/${basic.id}/withdraw`);
    const read = await svc.call('GET', '/api/v1/subscription', owner);
    expect(read.body.offeredPlans.find((p: { id: string }) => p.id === basic.id)).toMatchObject({ withdrawn: true });
    await svc.op('POST', `/operator/v1/plans/${pro.id}/withdraw`);
    const toWithdrawn = await svc.call('PUT', '/api/v1/subscription/plan', owner, { planId: pro.id, period: 'MONTHLY' });
    expect([toWithdrawn.status, problem(toWithdrawn.body)]).toEqual([422, 'plan-not-offered']);
    await svc.op('POST', `/operator/v1/plans/${basic.id}/offer`);
    await svc.op('POST', `/operator/v1/plans/${pro.id}/offer`);
  });

  it('PUT: 200 the subscription, 409 no-change, 422 plan-not-offered, 400 malformed', async () => {
    const { tenantId } = await signUp(svc, basic.id);
    const owner = await svc.issuer.session(tenantId);
    const ok = await svc.call('PUT', '/api/v1/subscription/plan', owner, { planId: pro.id, period: 'YEARLY' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ plan: { id: pro.id }, period: 'YEARLY', price: { amount: '900000.00', currency: 'COP' } });
    const same = await svc.call('PUT', '/api/v1/subscription/plan', owner, { planId: pro.id, period: 'YEARLY' });
    expect([same.status, problem(same.body)]).toEqual([409, 'no-change']);
    const unknown = await svc.call('PUT', '/api/v1/subscription/plan', owner, { planId: randomUUID(), period: 'YEARLY' });
    expect([unknown.status, problem(unknown.body)]).toEqual([422, 'plan-not-offered']);
    expect((await svc.call('PUT', '/api/v1/subscription/plan', owner, { planId: 'nope', period: 'WEEKLY' })).status).toBe(400);
  });

  it('cancel: 422 confirmation-required, 200 CANCELLED with suspension, 409 already-cancelled', async () => {
    const { tenantId } = await signUp(svc, basic.id);
    const owner = await svc.issuer.session(tenantId);
    const unconfirmed = await svc.call('POST', '/api/v1/subscription/cancel', owner, { confirm: false });
    expect([unconfirmed.status, problem(unconfirmed.body)]).toEqual([422, 'confirmation-required']);
    const done = await svc.call('POST', '/api/v1/subscription/cancel', owner, { confirm: true });
    expect(done).toMatchObject({ status: 200, body: { state: 'CANCELLED', suspension: 'applied' } });
    const again = await svc.call('POST', '/api/v1/subscription/cancel', owner, { confirm: true });
    expect([again.status, problem(again.body)]).toEqual([409, 'already-cancelled']);
  });

  it('the plan catalog is not writable here: no route on the application port writes a plan', async () => {
    const owner = await svc.issuer.session(randomUUID());
    for (const [method, path] of [['POST', '/api/v1/plans'], ['PUT', '/api/v1/plans/x'], ['PATCH', '/api/v1/plans/x'], ['DELETE', '/api/v1/plans/x']] as const) {
      expect([404]).toContain((await svc.call(method, path, owner, {})).status);
    }
  });
});
