import { randomUUID } from 'node:crypto';
import { Reconciler } from '../../src/subscriptions/subscription.reconciler';
import { asOwner } from '../support/db';
import { plan, setOffered, signUp } from '../support/fixtures';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

/** What an operator reads and changes of a gym's subscription from the console (015, US6). */
describe('subscriptions from the console (015)', () => {
  let svc: RunningService;
  let basic: { id: string; name: string };
  let pro: { id: string; name: string };
  const operatorId = randomUUID();
  beforeAll(async () => {
    svc = await RunningService.start();
    basic = await plan(svc);
    pro = await plan(svc, { monthlyPrice: '90000.00', yearlyPrice: '900000.00' });
  });
  afterAll(() => svc.stop());

  const path = (tenantId: string, rest = '') => `/operator/v1/tenants/${tenantId}/subscription${rest}`;
  const attached = async () => {
    const tenantId = randomUUID();
    svc.peers.known.add(tenantId);
    const res = await svc.console('POST', path(tenantId), { planId: basic.id, period: 'MONTHLY' }, { operatorId });
    expect(res.status).toBe(201);
    return { tenantId, etag: res.etag!, body: res.body };
  };
  const cancel = async (tenantId: string) => svc.call('POST', '/api/v1/subscription/cancel', await svc.issuer.session(tenantId), { confirm: true });
  const announced = (tenantId: string, type: string) => waitFor(async () => svc.published.find((p) => p.routingKey === type && p.body.tenantId === tenantId)?.body);
  const errorOf = (res: { status: number; body: { type: string } }) => [res.status, res.body.type.split('/').at(-1)];

  it('tells the plan of up to 50 gyms at once, and leaves out those without one', async () => {
    const [a, b] = [await attached(), await attached()];
    await svc.console('PUT', path(b.tenantId, '/plan'), { planId: pro.id, period: 'YEARLY' }, { ifMatch: b.etag });
    const of = (ids: string[]) => svc.console('GET', `/operator/v1/subscriptions?tenantIds=${ids.join(',')}`);

    const { status, body } = await of([a.tenantId, randomUUID(), b.tenantId]);
    expect(status).toBe(200);
    expect(body.items).toHaveLength(2);
    expect(body.items).toEqual(
      expect.arrayContaining([
        { tenantId: a.tenantId, state: 'ACTIVE', plan: { id: basic.id, name: basic.name }, period: 'MONTHLY' },
        { tenantId: b.tenantId, state: 'ACTIVE', plan: { id: pro.id, name: pro.name }, period: 'YEARLY' },
      ]),
    );
    const ids = (n: number) => Array.from({ length: n }, () => randomUUID());
    expect((await of(ids(50))).body).toEqual({ items: [] });
    for (const bad of [ids(51), ['x'], []]) expect((await of(bad)).status).toBe(400);
    expect((await svc.console('GET', '/operator/v1/subscriptions')).status).toBe(400);
  });

  it('asks for the version read when moving or restoring, and refuses an old one', async () => {
    const { tenantId, etag, body } = await attached();
    expect([etag, body.version]).toEqual(['"1"', 1]);
    const toPro = { planId: pro.id, period: 'MONTHLY' };
    expect(errorOf(await svc.console('PUT', path(tenantId, '/plan'), toPro))).toEqual([428, 'if-match-required']);
    expect(errorOf(await svc.console('PUT', path(tenantId, '/plan'), toPro, { ifMatch: '"9"' }))).toEqual([412, 'version-mismatch']);

    const both = await Promise.all([1, 2].map(() => svc.console('PUT', path(tenantId, '/plan'), toPro, { ifMatch: etag })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 412]);
    const read = await svc.console('GET', path(tenantId));
    expect(read.body).toMatchObject({ version: 2, plan: { id: pro.id } });
    expect(read.etag).toBe('"2"');

    await cancel(tenantId); // the gym's own change moves it too
    expect(errorOf(await svc.console('POST', path(tenantId, '/restore'), {}))).toEqual([428, 'if-match-required']);
    expect(errorOf(await svc.console('POST', path(tenantId, '/restore'), {}, { ifMatch: '"2"' }))).toEqual([412, 'version-mismatch']);
    const restored = await svc.console('POST', path(tenantId, '/restore'), {}, { ifMatch: '"3"' });
    expect(restored.body).toMatchObject({ state: 'ACTIVE', version: 4 });
    expect(restored.etag).toBe('"4"');
  });

  it("the reconciler's own bookkeeping does not move the version", async () => {
    const { tenantId } = await attached();
    svc.peers.down.add('organization');
    await cancel(tenantId);
    const before = await svc.console('GET', path(tenantId));
    expect(before.body.suspension).toBe('pending');
    svc.peers.down.delete('organization');
    await svc.core.get(Reconciler, { strict: false }).sweep();
    expect(await waitFor(async () => (await svc.console('GET', path(tenantId))).body.suspension === 'applied')).toBe(true);
    expect((await svc.console('GET', path(tenantId))).etag).toBe(before.etag);
    expect((await svc.console('POST', path(tenantId, '/restore'), {}, { ifMatch: before.etag })).status).toBe(200);
  });

  it('says who made each change: the operator by id, the server, the gym without naming its staff', async () => {
    const { tenantId, etag } = await attached();
    const moved = await svc.console('PUT', path(tenantId, '/plan'), { planId: pro.id, period: 'YEARLY' }, { ifMatch: etag, operatorId });
    await svc.call('PUT', '/api/v1/subscription/plan', await svc.issuer.session(tenantId), { planId: basic.id, period: 'YEARLY' });
    await cancel(tenantId);
    const { etag: last } = await svc.console('GET', path(tenantId));
    await svc.op('POST', path(tenantId, '/restore'), {}, { 'x-operator-credential': 'test_operator_credential_0123456789', 'if-match': last! });
    expect(moved.status).toBe(200);

    const { status, body, text } = await svc.console('GET', path(tenantId, '/changes'));
    expect(status).toBe(200);
    expect(body.items.map((c: { kind: string; actor: unknown }) => [c.kind, c.actor])).toEqual([
      ['RESTORED', { type: 'SERVER' }],
      ['CANCELLED', { type: 'GYM' }],
      ['CHANGED', { type: 'GYM' }],
      ['CHANGED', { type: 'OPERATOR', id: operatorId }],
      ['ACTIVATED', { type: 'OPERATOR', id: operatorId }],
    ]);
    expect(body.items[3]).toEqual({
      kind: 'CHANGED',
      fromPlan: { id: basic.id, name: basic.name },
      toPlan: { id: pro.id, name: pro.name },
      fromPeriod: 'MONTHLY',
      toPeriod: 'YEARLY',
      price: { amount: '900000.00', currency: 'COP' },
      actor: { type: 'OPERATOR', id: operatorId },
      occurredAt: expect.any(String),
    });
    expect(body.items[1]).toMatchObject({ toPlan: null, price: null });
    const staff = await asOwner<{ actor_staff_id: string }>("SELECT actor_staff_id FROM subscription_changes WHERE tenant_id = $1 AND actor_type = 'STAFF'", [tenantId]);
    expect(staff).toHaveLength(2);
    for (const { actor_staff_id } of staff) expect(text).not.toContain(actor_staff_id);
  });

  it('a sign-up is its own author, and a gym with no subscription has no history', async () => {
    const { tenantId } = await signUp(svc, basic.id);
    expect((await svc.console('GET', path(tenantId, '/changes'))).body.items).toMatchObject([{ kind: 'ACTIVATED', actor: { type: 'SIGNUP' } }]);
    expect((await svc.console('GET', path(randomUUID(), '/changes'))).body).toEqual({ items: [] });
  });

  it('attaching twice leaves one subscription and answers 200 with the one there is', async () => {
    const { tenantId } = await attached();
    const again = await svc.console('POST', path(tenantId), { planId: pro.id, period: 'YEARLY' });
    expect([again.status, again.body.plan.id, again.body.period, again.etag]).toEqual([200, basic.id, 'MONTHLY', '"1"']);
    expect((await svc.console('GET', path(tenantId, '/changes'))).body.items).toHaveLength(1);
  });

  it('keeps the refusals it had', async () => {
    const { tenantId, etag } = await attached();
    const old = await plan(svc);
    await setOffered(svc, old.id, 'withdraw');
    const move = (planId: string, ifMatch = etag) => svc.console('PUT', path(tenantId, '/plan'), { planId, period: 'MONTHLY' }, { ifMatch });
    expect(errorOf(await move(old.id))).toEqual([422, 'plan-not-offered']);
    expect(errorOf(await move(basic.id))).toEqual([409, 'no-change']);
    expect(errorOf(await svc.console('POST', path(tenantId, '/restore'), {}, { ifMatch: etag }))).toEqual([409, 'not-cancelled']);
    await cancel(tenantId);
    expect(errorOf(await move(pro.id, '"2"'))).toEqual([409, 'already-cancelled']);
  });

  it("the gym's trail says Virtue for the operator, staff for the gym's, and the system for a sign-up", async () => {
    const { tenantId, etag } = await attached();
    await svc.console('PUT', path(tenantId, '/plan'), { planId: pro.id, period: 'MONTHLY' }, { ifMatch: etag, operatorId });
    await cancel(tenantId);
    for (const type of ['subscription.activated', 'subscription.changed']) {
      const event = await announced(tenantId, type);
      expect(event).toMatchObject({ actorType: 'VIRTUE', actorStaffId: null });
      expect(JSON.stringify(event)).not.toContain(operatorId);
    }
    expect(await announced(tenantId, 'subscription.cancelled')).toMatchObject({ actorType: 'STAFF', actorStaffId: expect.any(String) });
    const signedUp = await signUp(svc, basic.id);
    expect(await announced(signedUp.tenantId, 'subscription.activated')).toMatchObject({ actorType: 'SYSTEM', actorStaffId: null });
  });
});
