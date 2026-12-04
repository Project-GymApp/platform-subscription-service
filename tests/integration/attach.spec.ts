import { randomUUID } from 'node:crypto';
import { asOwner } from '../support/db';
import { plan } from '../support/fixtures';
import { RunningService } from '../support/service';

describe('attach and entitlements (US4, US5)', () => {
  let svc: RunningService;
  let planId: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    planId = (await plan(svc)).id;
  });
  afterAll(() => svc.stop());

  const gym = () => {
    const id = randomUUID();
    svc.peers.known.add(id);
    return id;
  };

  it('attach creates once; again and concurrent attaches return the one', async () => {
    const t = gym();
    const first = await svc.op('POST', `/operator/v1/tenants/${t}/subscription`, { planId, period: 'MONTHLY' });
    expect(first.status).toBe(201);
    const again = await svc.op('POST', `/operator/v1/tenants/${t}/subscription`, { planId, period: 'YEARLY' });
    expect(again.status).toBe(200);
    expect(again.body.period).toBe('MONTHLY'); // nothing changed by a repeat

    const u = gym();
    const both = await Promise.all([1, 2].map(() => svc.op('POST', `/operator/v1/tenants/${u}/subscription`, { planId, period: 'MONTHLY' })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(await asOwner('SELECT 1 FROM subscriptions WHERE tenant_id = $1', [u])).toHaveLength(1);
  });

  it('a made-up gym is 404 and creates nothing; Organization down is 503', async () => {
    const ghost = randomUUID();
    expect((await svc.op('POST', `/operator/v1/tenants/${ghost}/subscription`, { planId, period: 'MONTHLY' })).status).toBe(404);
    expect(await asOwner('SELECT 1 FROM subscriptions WHERE tenant_id = $1', [ghost])).toHaveLength(0);
    svc.peers.down.add('organization');
    expect((await svc.op('POST', `/operator/v1/tenants/${randomUUID()}/subscription`, { planId, period: 'MONTHLY' })).status).toBe(503);
    svc.peers.down.delete('organization');
  });

  it('entitlements: ACTIVE, CANCELLED, NONE; token rules', async () => {
    const t = gym();
    const token = await svc.issuer.service({ scope: 'subscription:entitlements' });
    const path = (id: string) => `/internal/v1/tenants/${id}/entitlements`;
    expect((await svc.call('GET', path(t), token)).body).toEqual({ subscriptionStatus: 'NONE', planName: null, entitlements: {} });
    await svc.op('POST', `/operator/v1/tenants/${t}/subscription`, { planId, period: 'MONTHLY' });
    const active = await svc.call('GET', path(t), token);
    expect(active.body).toMatchObject({ subscriptionStatus: 'ACTIVE', entitlements: {} });
    expect(typeof active.body.planName).toBe('string');
    await svc.issuer.session(t).then((s) => svc.call('POST', '/api/v1/subscription/cancel', s, { confirm: true }));
    expect((await svc.call('GET', path(t), token)).body.subscriptionStatus).toBe('CANCELLED');

    expect((await svc.call('GET', path(t))).status).toBe(401);
    expect((await svc.call('GET', path(t), await svc.issuer.service({ aud: 'billing', scope: 'subscription:entitlements' }))).status).toBe(401);
    expect((await svc.call('GET', path(t), await svc.issuer.service({ scope: 'other:scope' }))).status).toBe(403);
    expect((await svc.call('GET', path(t), await svc.issuer.session(t))).status).toBe(401);
  });
});
