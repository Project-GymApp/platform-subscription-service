import { randomUUID } from 'node:crypto';
import { asOwner } from '../support/db';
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
    const edited = await svc.console('PATCH', `/operator/v1/plans/${p.id}`, { description: 'nueva', monthlyPrice: '50000' }, { ifMatch: '"1"' });
    expect(edited.body).toMatchObject({ description: 'nueva', monthlyPrice: '50000.00', version: 2 });
    expect(edited.etag).toBe('"2"');
    expect((await svc.call('GET', '/public/v1/signup-options')).body.plans.find((x: { id: string }) => x.id === p.id).description).toBe('nueva');
    await svc.console('POST', `/operator/v1/plans/${p.id}/withdraw`, undefined, { ifMatch: '"2"' });
    expect((await svc.call('GET', '/public/v1/signup-options')).body.plans.some((x: { id: string }) => x.id === p.id)).toBe(false);
    await svc.console('POST', `/operator/v1/plans/${p.id}/offer`, undefined, { ifMatch: '"3"' });
    expect((await svc.call('GET', '/public/v1/signup-options')).body.plans.some((x: { id: string }) => x.id === p.id)).toBe(true);
  });

  it('rejects bad prices and has no delete or rename', async () => {
    expect((await svc.op('POST', '/operator/v1/plans', { name: 'x', monthlyPrice: '-1', yearlyPrice: '1', currency: 'COP' })).status).toBe(400);
    expect((await svc.op('POST', '/operator/v1/plans', { name: 'y', monthlyPrice: '1.5e3', yearlyPrice: '1', currency: 'COP' })).status).toBe(400);
    const p = await plan(svc);
    expect((await svc.op('DELETE', `/operator/v1/plans/${p.id}`)).status).toBe(404);
    const renamed = await svc.console('PATCH', `/operator/v1/plans/${p.id}`, { name: 'Otro' }, { ifMatch: '"1"' });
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
    await svc.console('POST', `/operator/v1/plans/${p.id}/withdraw`, undefined, { ifMatch: '"1"' });
    expect((await svc.call('POST', '/public/v1/signups', undefined, signupBody(p.id))).status).toBe(422);
  });

  describe('changing one (015)', () => {
    const operatorId = randomUUID();
    const actions = async (id: string) => (await svc.console('GET', `/operator/v1/plans/${id}/actions`)).body.items as Array<Record<string, unknown>>;

    it('asks for the version read, and refuses an old one without changing anything', async () => {
      const { id } = await plan(svc);
      for (const [method, path, body] of [['PATCH', id, { monthlyPrice: '1' }], ['POST', `${id}/withdraw`], ['POST', `${id}/offer`]] as const) {
        const without = await svc.console(method, `/operator/v1/plans/${path}`, body);
        expect([without.status, without.body.type]).toEqual([428, 'https://virtue.app/errors/if-match-required']);
        const old = await svc.console(method, `/operator/v1/plans/${path}`, body, { ifMatch: '"7"' });
        expect([old.status, old.body.type]).toEqual([412, 'https://virtue.app/errors/version-mismatch']);
      }
      const read = await svc.console('GET', `/operator/v1/plans/${id}`);
      expect(read.body).toMatchObject({ version: 1, monthlyPrice: '40000.00', status: 'OFFERED' });
      expect(read.etag).toBe('"1"');
      expect(await actions(id)).toHaveLength(1);
      expect((await svc.console('PATCH', `/operator/v1/plans/${randomUUID()}`, { monthlyPrice: '1' }, { ifMatch: '"1"' })).status).toBe(404);
    });

    it('of two edits at once, one wins', async () => {
      for (let i = 0; i < 10; i++) {
        const { id } = await plan(svc);
        const both = await Promise.all(['10000.00', '20000.00'].map((monthlyPrice) => svc.console('PATCH', `/operator/v1/plans/${id}`, { monthlyPrice }, { ifMatch: '"1"' })));
        expect(both.map((r) => r.status).sort()).toEqual([200, 412]);
        const won = both.find((r) => r.status === 200)!;
        expect((await svc.console('GET', `/operator/v1/plans/${id}`)).body).toMatchObject({ version: 2, monthlyPrice: won.body.monthlyPrice });
        expect(await actions(id)).toHaveLength(2);
      }
    });

    it('records who did what, with the values before and after; a change of nothing is none', async () => {
      const { id } = await plan(svc);
      const by = (ifMatch: string) => ({ ifMatch, operatorId });
      await svc.console('PATCH', `/operator/v1/plans/${id}`, { monthlyPrice: '45000', description: 'Para empezar', currency: 'COP' }, by('"1"'));
      await svc.console('PATCH', `/operator/v1/plans/${id}`, { monthlyPrice: '45000.00' }, by('"2"'));
      await svc.console('POST', `/operator/v1/plans/${id}/withdraw`, undefined, by('"2"'));
      await svc.console('POST', `/operator/v1/plans/${id}/withdraw`, undefined, by('"3"'));
      await svc.console('POST', `/operator/v1/plans/${id}/offer`, undefined, by('"3"'));
      const actor = { type: 'OPERATOR', id: operatorId };
      expect(await actions(id)).toEqual([
        { kind: 'OFFERED', detail: {}, actor, occurredAt: expect.any(String) },
        { kind: 'WITHDRAWN', detail: {}, actor, occurredAt: expect.any(String) },
        {
          kind: 'EDITED',
          detail: { before: { description: '', monthlyPrice: '40000.00' }, after: { description: 'Para empezar', monthlyPrice: '45000.00' } },
          actor,
          occurredAt: expect.any(String),
        },
        { kind: 'CREATED', detail: {}, actor: { type: 'SERVER' }, occurredAt: expect.any(String) },
      ]);
      expect((await svc.console('GET', `/operator/v1/plans/${randomUUID()}/actions`)).status).toBe(404);
    });

    it('a refused creation leaves no action', async () => {
      const { name } = await plan(svc);
      const count = async () => (await asOwner<{ n: number }>(`SELECT count(*)::int AS n FROM operator_actions WHERE kind = 'CREATED'`))[0].n;
      const before = await count();
      expect((await svc.console('POST', '/operator/v1/plans', { name, monthlyPrice: '1', yearlyPrice: '1', currency: 'COP' })).body.type).toBe('https://virtue.app/errors/plan-name-taken');
      expect(await count()).toBe(before);
    });

    it('knows which gyms are on it: those whose subscription is active', async () => {
      const p = await plan(svc);
      const other = await plan(svc);
      const gyms = [randomUUID(), randomUUID(), randomUUID()];
      for (const tenant of gyms) svc.peers.known.add(tenant);
      for (const tenant of gyms) await svc.op('POST', `/operator/v1/tenants/${tenant}/subscription`, { planId: p.id, period: 'MONTHLY' });
      const staff = (tenant: string) => svc.issuer.session(tenant);
      await svc.call('POST', '/api/v1/subscription/cancel', await staff(gyms[1]), { confirm: true });
      await svc.call('PUT', '/api/v1/subscription/plan', await staff(gyms[2]), { planId: other.id, period: 'YEARLY' });
      expect((await svc.console('GET', `/operator/v1/plans/${p.id}/tenants`)).body).toEqual({ tenantIds: [gyms[0]], truncated: false });
      const list = (await svc.console('GET', '/operator/v1/plans')).body.items as Array<{ id: string; gyms: number }>;
      expect([p, other].map(({ id }) => list.find((x) => x.id === id)?.gyms)).toEqual([1, 1]);
      expect((await svc.console('GET', `/operator/v1/plans/${other.id}`)).body.gyms).toBe(1);
      expect((await svc.console('GET', `/operator/v1/plans/${randomUUID()}/tenants`)).status).toBe(404);
    });
  });
});
