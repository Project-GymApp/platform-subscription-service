import { randomUUID } from 'node:crypto';
import { asOwner } from '../support/db';
import { plan, signUp } from '../support/fixtures';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

describe('staff subscription (US3, US6)', () => {
  let svc: RunningService;
  let basic: string;
  let pro: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    basic = (await plan(svc)).id;
    pro = (await plan(svc, { monthlyPrice: '90000.00', yearlyPrice: '900000.00' })).id;
  });
  afterAll(() => svc.stop());

  it('reads, changes at once, records history and refuses a no-op', async () => {
    const { tenantId } = await signUp(svc, basic);
    const owner = await svc.issuer.session(tenantId);
    const read = await svc.call('GET', '/api/v1/subscription', owner);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ state: 'ACTIVE', period: 'MONTHLY', price: { amount: '40000.00', currency: 'COP' }, suspension: 'none' });
    expect(read.body.offeredPlans.some((p: { id: string }) => p.id === pro)).toBe(true);

    const change = await svc.call('PUT', '/api/v1/subscription/plan', owner, { planId: pro, period: 'YEARLY' });
    expect(change.status).toBe(200);
    expect(change.body).toMatchObject({ plan: { id: pro }, period: 'YEARLY', price: { amount: '900000.00' } });
    expect((await svc.call('PUT', '/api/v1/subscription/plan', owner, { planId: pro, period: 'YEARLY' })).status).toBe(409);
    const history = await asOwner<{ kind: string }>('SELECT kind FROM subscription_changes WHERE tenant_id = $1 ORDER BY occurred_at', [tenantId]);
    expect(history.map((h) => h.kind)).toEqual(['ACTIVATED', 'CHANGED']);
    expect(await waitFor(async () => svc.published.some((p) => p.routingKey === 'subscription.changed' && p.body.tenantId === tenantId))).toBe(true);
  });

  it('permissions: read-only staff cannot change; none cannot read', async () => {
    const { tenantId } = await signUp(svc, basic);
    const reader = await svc.issuer.session(tenantId, ['subscription.read']);
    expect((await svc.call('GET', '/api/v1/subscription', reader)).status).toBe(200);
    expect((await svc.call('PUT', '/api/v1/subscription/plan', reader, { planId: pro, period: 'MONTHLY' })).status).toBe(403);
    expect((await svc.call('POST', '/api/v1/subscription/cancel', reader, { confirm: true })).status).toBe(403);
    const none = await svc.issuer.session(tenantId, []);
    expect((await svc.call('GET', '/api/v1/subscription', none)).status).toBe(403);
    expect((await svc.call('GET', '/api/v1/subscription')).status).toBe(401);
  });

  it('cancel suspends the gym through Organization; restore lifts it; another cause stays', async () => {
    const { tenantId } = await signUp(svc, basic);
    const owner = await svc.issuer.session(tenantId);
    expect((await svc.call('POST', '/api/v1/subscription/cancel', owner, { confirm: false })).status).toBe(422);
    const cancelled = await svc.call('POST', '/api/v1/subscription/cancel', owner, { confirm: true });
    expect(cancelled.body).toMatchObject({ state: 'CANCELLED', suspension: 'applied' });
    expect(svc.peers.suspensions.get(tenantId)?.has('SUBSCRIPTION')).toBe(true);

    svc.peers.suspensions.get(tenantId)!.add('OPERATOR'); // Virtue suspended it too
    const restored = await svc.console('POST', `/operator/v1/tenants/${tenantId}/subscription/restore`, {}, { ifMatch: '"2"' });
    expect(restored.body).toMatchObject({ state: 'ACTIVE', suspension: 'none' });
    expect([...svc.peers.suspensions.get(tenantId)!]).toEqual(['OPERATOR']); // still suspended by the operator
  });

  it('cancel with Organization down says pending, and the reconciler finishes it', async () => {
    const { tenantId } = await signUp(svc, basic);
    const owner = await svc.issuer.session(tenantId);
    svc.peers.down.add('organization');
    const cancelled = await svc.call('POST', '/api/v1/subscription/cancel', owner, { confirm: true });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ state: 'CANCELLED', suspension: 'pending' });
    svc.peers.down.delete('organization');
    expect(await waitFor(async () => svc.peers.suspensions.get(tenantId)?.has('SUBSCRIPTION'))).toBe(true);
    expect((await svc.call('GET', '/api/v1/subscription', owner)).body.suspension).toBe('applied');
  });

  it('a gym with no subscription gets 404', async () => {
    const owner = await svc.issuer.session(randomUUID());
    expect((await svc.call('GET', '/api/v1/subscription', owner)).status).toBe(404);
  });
});
