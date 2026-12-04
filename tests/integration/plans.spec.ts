import { randomUUID } from 'node:crypto';
import { plan, signupBody } from '../support/fixtures';
import { RunningService } from '../support/service';

describe('plans (US2)', () => {
  let svc: RunningService;
  beforeAll(async () => (svc = await RunningService.start()));
  afterAll(() => svc.stop());

  it('refuses a name that differs only by case or spaces', async () => {
    const u = randomUUID().slice(0, 8);
    const p = await plan(svc, { name: `Básico ${u}` });
    const clash = await svc.op('POST', '/operator/v1/plans', { name: `  básico   ${u.toUpperCase()} `, monthlyPrice: '1', yearlyPrice: '10', currency: 'COP' });
    expect(clash.status).toBe(409);
    expect(p.id).toBeDefined();
  });

  it('edits at once, withdraws and re-offers; options follow', async () => {
    const p = await plan(svc);
    expect((await svc.call('GET', '/public/v1/signup-options')).body.plans.some((x: { id: string }) => x.id === p.id)).toBe(true);
    const edited = await svc.op('PATCH', `/operator/v1/plans/${p.id}`, { description: 'nueva', monthlyPrice: '50000' });
    expect(edited.body).toMatchObject({ description: 'nueva', monthlyPrice: '50000.00' });
    expect((await svc.call('GET', '/public/v1/signup-options')).body.plans.find((x: { id: string }) => x.id === p.id).description).toBe('nueva');
    await svc.op('POST', `/operator/v1/plans/${p.id}/withdraw`);
    expect((await svc.call('GET', '/public/v1/signup-options')).body.plans.some((x: { id: string }) => x.id === p.id)).toBe(false);
    await svc.op('POST', `/operator/v1/plans/${p.id}/offer`);
    expect((await svc.call('GET', '/public/v1/signup-options')).body.plans.some((x: { id: string }) => x.id === p.id)).toBe(true);
  });

  it('rejects bad prices and has no delete or rename', async () => {
    expect((await svc.op('POST', '/operator/v1/plans', { name: 'x', monthlyPrice: '-1', yearlyPrice: '1', currency: 'COP' })).status).toBe(400);
    expect((await svc.op('POST', '/operator/v1/plans', { name: 'y', monthlyPrice: '1.5e3', yearlyPrice: '1', currency: 'COP' })).status).toBe(400);
    const p = await plan(svc);
    expect((await svc.op('DELETE', `/operator/v1/plans/${p.id}`)).status).toBe(404);
    const renamed = await svc.op('PATCH', `/operator/v1/plans/${p.id}`, { name: 'Otro' });
    expect(renamed.status).toBe(400); // name is not a patchable field
  });

  it('a staff session, or nothing, cannot reach the operator port', async () => {
    const session = await svc.issuer.session('11111111-1111-4111-8111-111111111111');
    expect((await svc.op('GET', '/operator/v1/plans', undefined, { authorization: `Bearer ${session}` })).status).toBe(401);
    expect((await svc.op('GET', '/operator/v1/plans', undefined, {})).status).toBe(401);
    expect((await svc.op('GET', '/operator/v1/plans', undefined, { 'x-operator-credential': 'wrong' })).status).toBe(401);
    // Even with the right credential, an Authorization header is refused.
    expect((await svc.op('GET', '/operator/v1/plans', undefined, { 'x-operator-credential': 'test_operator_credential_0123456789', authorization: `Bearer ${session}` })).status).toBe(401);
  });

  it('a withdrawn plan is refused at submit', async () => {
    const p = await plan(svc);
    await svc.op('POST', `/operator/v1/plans/${p.id}/withdraw`);
    expect((await svc.call('POST', '/public/v1/signups', undefined, signupBody(p.id))).status).toBe(422);
  });
});
