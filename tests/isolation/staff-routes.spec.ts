import { asOwner } from '../support/db';
import { plan, signUp } from '../support/fixtures';
import { RunningService } from '../support/service';

describe('tenant isolation of staff routes (US6)', () => {
  let svc: RunningService;
  let planId: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    planId = (await plan(svc)).id;
  });
  afterAll(() => svc.stop());

  it("gym A's session never reads, changes or cancels gym B's subscription", async () => {
    const a = await signUp(svc, planId);
    const b = await signUp(svc, planId);
    const other = await plan(svc);
    const sessionA = await svc.issuer.session(a.tenantId);

    const before = await asOwner('SELECT count(*)::int AS n FROM subscription_changes WHERE tenant_id = $1', [b.tenantId]);
    // Naming gym B in a body, a query or a header changes nothing: the gym is the session's.
    const change = await svc.call('PUT', `/api/v1/subscription/plan?tenantId=${b.tenantId}`, sessionA,
      { planId: other.id, period: 'YEARLY', tenantId: b.tenantId }, { 'x-virtue-tenant-id': b.tenantId });
    expect([200, 400]).toContain(change.status);
    const bRow = await asOwner<{ plan_id: string; state: string }>('SELECT plan_id, state FROM subscriptions WHERE tenant_id = $1', [b.tenantId]);
    expect(bRow[0]).toEqual({ plan_id: planId, state: 'ACTIVE' });
    expect(await asOwner('SELECT count(*)::int AS n FROM subscription_changes WHERE tenant_id = $1', [b.tenantId])).toEqual(before);

    const read = await svc.call('GET', `/api/v1/subscription?tenantId=${b.tenantId}`, sessionA);
    expect(read.body.plan?.id).not.toBe(undefined);
    expect(JSON.stringify(read.body)).not.toContain(b.tenantId);
    await svc.call('POST', '/api/v1/subscription/cancel', sessionA, { confirm: true });
    expect((await asOwner<{ state: string }>('SELECT state FROM subscriptions WHERE tenant_id = $1', [b.tenantId]))[0].state).toBe('ACTIVE');
  });

  it('every operator route refuses a staff session carrying every permission', async () => {
    const { tenantId } = await signUp(svc, planId);
    const all = await svc.issuer.session(tenantId);
    const routes: Array<[string, string]> = [
      ['GET', '/operator/v1/plans'],
      ['GET', `/operator/v1/tenants/${tenantId}/subscription`],
      ['POST', `/operator/v1/tenants/${tenantId}/subscription/restore`],
      ['GET', '/operator/v1/signups'],
    ];
    for (const [m, p] of routes) expect((await svc.op(m, p, m === 'POST' ? {} : undefined, { authorization: `Bearer ${all}` })).status).toBe(401);
  });

  it('operator signup lists never show the confirmation hash', async () => {
    await signUp(svc, planId);
    const list = await svc.op('GET', '/operator/v1/signups?limit=5');
    expect(JSON.stringify(list.body)).not.toMatch(/confirmation|hash/i);
  });
});
