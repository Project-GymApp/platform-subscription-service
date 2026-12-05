import { asOwner } from '../support/db';
import { plan, signUp } from '../support/fixtures';
import { RunningService } from '../support/service';
import { Reconciler } from '../../src/subscriptions/subscription.reconciler';
import { waitFor } from '../support/wait';

describe('reconciler (R-607)', () => {
  let svc: RunningService;
  let planId: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    planId = (await plan(svc)).id;
  });
  afterAll(() => svc.stop());

  it('CANCELLED with LIFTED sends PUT then records APPLIED; ACTIVE with APPLIED sends DELETE', async () => {
    const { tenantId } = await signUp(svc, planId);
    await asOwner(`UPDATE subscriptions SET state = 'CANCELLED' WHERE tenant_id = $1`, [tenantId]);
    expect(await waitFor(async () => svc.peers.suspensions.get(tenantId)?.has('SUBSCRIPTION'))).toBe(true);
    expect(await waitFor(async () => (await asOwner<{ gym_suspension: string }>('SELECT gym_suspension FROM subscriptions WHERE tenant_id = $1', [tenantId]))[0].gym_suspension === 'APPLIED')).toBe(true);

    await asOwner(`UPDATE subscriptions SET state = 'ACTIVE' WHERE tenant_id = $1`, [tenantId]);
    expect(await waitFor(async () => svc.peers.suspensions.get(tenantId)?.has('SUBSCRIPTION') === false)).toBe(true);
  });

  it('Organization down: kept pending, retried, never duplicated once agreed', async () => {
    const { tenantId } = await signUp(svc, planId);
    svc.peers.down.add('organization');
    await asOwner(`UPDATE subscriptions SET state = 'CANCELLED' WHERE tenant_id = $1`, [tenantId]);
    await svc.core.get(Reconciler, { strict: false }).sweep();
    expect((await asOwner<{ gym_suspension: string }>('SELECT gym_suspension FROM subscriptions WHERE tenant_id = $1', [tenantId]))[0].gym_suspension).toBe('LIFTED');
    svc.peers.down.delete('organization');
    expect(await waitFor(async () => (await asOwner<{ gym_suspension: string }>('SELECT gym_suspension FROM subscriptions WHERE tenant_id = $1', [tenantId]))[0].gym_suspension === 'APPLIED')).toBe(true);
    const puts = svc.peers.callsTo('organization', 'PUT', `${tenantId}/suspensions/SUBSCRIPTION`).length;
    await svc.core.get(Reconciler, { strict: false }).sweep();
    expect(svc.peers.callsTo('organization', 'PUT', `${tenantId}/suspensions/SUBSCRIPTION`)).toHaveLength(puts);
  });
});
