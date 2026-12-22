import { outbox } from '../support/db';
import { plan, signUp } from '../support/fixtures';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

/** Events: full envelope, exactly the listed payload, one event per change. */
describe('contract: subscription events (exchange subscription)', () => {
  let svc: RunningService;
  let basic: string;
  let pro: string;
  let proName: string;
  let basicName: string;
  beforeAll(async () => {
    svc = await RunningService.start();
    const a = await plan(svc);
    const b = await plan(svc, { monthlyPrice: '90000.00', yearlyPrice: '900000.00' });
    [basic, basicName, pro, proName] = [a.id, a.name, b.id, b.name];
  });
  afterAll(() => svc.stop());

  const envelopeOf = (tenantId: string, type: string) =>
    waitFor(async () => {
      const found = svc.published.filter((p) => p.routingKey === type && p.body.tenantId === tenantId);
      return found.length ? found : undefined;
    });

  it('activated, changed and cancelled carry the envelope and exactly their payload', async () => {
    const { tenantId } = await signUp(svc, basic);
    const owner = await svc.issuer.session(tenantId);
    await svc.call('PUT', '/api/v1/subscription/plan', owner, { planId: pro, period: 'MONTHLY' });
    await svc.call('POST', '/api/v1/subscription/cancel', owner, { confirm: true });

    const shape = { eventVersion: 1, tenantId, eventId: expect.any(String), occurredAt: expect.any(String), traceparent: expect.anything() };
    const activated = (await envelopeOf(tenantId, 'subscription.activated'))![0];
    expect(activated.exchange).toBe('subscription');
    expect(activated.body).toMatchObject({ ...shape, eventType: 'subscription.activated', actorType: 'SYSTEM', actorStaffId: null });
    expect(activated.body.payload).toEqual({ tenantId, planName: basicName });

    const changed = (await envelopeOf(tenantId, 'subscription.changed'))![0];
    expect(changed.body).toMatchObject({ ...shape, eventType: 'subscription.changed', actorType: 'STAFF' });
    expect(changed.body.actorStaffId).toEqual(expect.any(String));
    expect(changed.body.payload).toEqual({ tenantId, fromPlan: basicName, toPlan: proName });

    const cancelled = (await envelopeOf(tenantId, 'subscription.cancelled'))![0];
    expect(cancelled.body).toMatchObject({ ...shape, eventType: 'subscription.cancelled', actorType: 'STAFF' });
    expect(cancelled.body.payload).toEqual({ tenantId });

    // No price, person or email anywhere in what was announced.
    const text = JSON.stringify([activated.body, changed.body, cancelled.body]);
    expect(text).not.toMatch(/@|40000|90000/);
  });

  it('a period-only change is announced with equal plan names; the operator acts as VIRTUE', async () => {
    const { tenantId } = await signUp(svc, basic);
    await svc.console('PUT', `/operator/v1/tenants/${tenantId}/subscription/plan`, { planId: basic, period: 'YEARLY' }, { ifMatch: '"1"' });
    const changed = (await envelopeOf(tenantId, 'subscription.changed'))![0];
    expect(changed.body.payload).toEqual({ tenantId, fromPlan: basicName, toPlan: basicName });
    expect(changed.body).toMatchObject({ actorType: 'VIRTUE', actorStaffId: null });
  });

  it('one event per change under a concurrent double change; subscription.expired is never published', async () => {
    const { tenantId } = await signUp(svc, basic);
    const owner = await svc.issuer.session(tenantId);
    const results = await Promise.all([
      svc.call('PUT', '/api/v1/subscription/plan', owner, { planId: pro, period: 'MONTHLY' }),
      svc.call('PUT', '/api/v1/subscription/plan', owner, { planId: pro, period: 'MONTHLY' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    await waitFor(async () => (await outbox(tenantId)).every((e) => e.eventType));
    const types = (await outbox(tenantId)).map((e) => e.eventType);
    expect(types.filter((t) => t === 'subscription.changed')).toHaveLength(1);
    expect(svc.published.some((p) => p.routingKey === 'subscription.expired')).toBe(false);
  });
});
