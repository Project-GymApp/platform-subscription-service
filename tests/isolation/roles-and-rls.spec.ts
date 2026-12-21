import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { appUrl, inTenant, ownerUrl, rawClient } from '../support/db';

/** 002's isolation guarantees, run as subscription_app through a raw client so they cannot depend on application code. */
describe('database roles and row-level security', () => {
  let app: Client;
  let owner: Client;
  const gymA = randomUUID();
  const gymB = randomUUID();
  let planId: string;

  beforeAll(async () => {
    app = await rawClient(appUrl());
    owner = await rawClient(ownerUrl());
    planId = randomUUID();
    await owner.query(`INSERT INTO plans (id, name, name_key, monthly_price, yearly_price, currency) VALUES ($1, $2, $2, 1, 10, 'COP')`, [planId, `iso-${planId}`]);
    for (const t of [gymA, gymB]) {
      await inTenant(app, t, async () => {
        await app.query(`INSERT INTO subscriptions (id, tenant_id, plan_id, period, state, started_at) VALUES ($1, $2, $3, 'MONTHLY', 'ACTIVE', now())`, [randomUUID(), t, planId]);
      });
    }
  });
  afterAll(async () => {
    await app.end();
    await owner.end();
  });

  const seen = (tenant: string | null) =>
    inTenant(app, tenant, async () => (await app.query<{ tenant_id: string }>('SELECT tenant_id FROM subscriptions WHERE tenant_id = ANY($1)', [[gymA, gymB]])).rows.map((r) => r.tenant_id));

  it('subscription_app is not superuser or BYPASSRLS and owns nothing', async () => {
    const { rows } = await owner.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'subscription_app'");
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    expect((await owner.query("SELECT c.relname FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'subscription_app'")).rows).toEqual([]);
  });

  it('has DELETE on nothing, and UPDATE not on the append-only history', async () => {
    const { rows } = await owner.query<{ table_name: string; privilege_type: string }>(
      "SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = 'subscription_app'");
    expect(rows.filter((r) => r.privilege_type === 'DELETE')).toEqual([]);
    const appendOnly = ['subscription_changes', 'sign_up_messages', 'operator_actions'];
    for (const table of appendOnly) expect(rows.filter((r) => r.table_name === table).map((r) => r.privilege_type).sort()).toEqual(['INSERT', 'SELECT']);
  });

  it('a gym sees only its own rows; no gym set sees none', async () => {
    expect(await seen(gymA)).toEqual([gymA]);
    expect(await seen(gymB)).toEqual([gymB]);
    expect(await seen(null)).toEqual([]);
  });

  it('platform mode reads across gyms but cannot write', async () => {
    await app.query('BEGIN');
    await app.query("SELECT set_config('virtue.platform', 'on', true)");
    const read = await app.query('SELECT tenant_id FROM subscriptions WHERE tenant_id = ANY($1)', [[gymA, gymB]]);
    expect(read.rows).toHaveLength(2);
    const write = await app.query(`UPDATE subscriptions SET period = 'YEARLY' WHERE tenant_id = $1`, [gymA]);
    expect(write.rowCount).toBe(0);
    await app.query('ROLLBACK');
  });

  it('names an operator only on what an operator did', async () => {
    const change = (actor: string) =>
      inTenant(app, gymA, () =>
        app.query(
          `INSERT INTO subscription_changes (id, tenant_id, subscription_id, kind, actor_type, actor_operator_id, occurred_at)
           SELECT $1, tenant_id, id, 'CHANGED', $2, $3, now() FROM subscriptions WHERE tenant_id = $4`,
          [randomUUID(), actor, randomUUID(), gymA],
        ),
      );
    await expect(change('STAFF')).rejects.toThrow(/subscription_changes_operator/);
    expect((await change('OPERATOR')).rowCount).toBe(1);
  });

  it('a gym cannot write a row for another gym', async () => {
    await expect(inTenant(app, gymA, () => app.query(
      `INSERT INTO subscriptions (id, tenant_id, plan_id, period, state, started_at) VALUES ($1, $2, $3, 'MONTHLY', 'ACTIVE', now())`, [randomUUID(), randomUUID(), planId]))).rejects.toThrow();
  });

  it('history cannot be rewritten or deleted by the application role', async () => {
    await expect(inTenant(app, gymA, () => app.query('DELETE FROM subscription_changes'))).rejects.toThrow(/permission denied/);
    await expect(inTenant(app, gymA, () => app.query(`UPDATE subscription_changes SET kind = 'CHANGED'`))).rejects.toThrow(/permission denied/);
    for (const table of ['operator_actions', 'sign_up_messages']) {
      await expect(inTenant(app, null, () => app.query(`DELETE FROM ${table}`))).rejects.toThrow(/permission denied/);
      await expect(inTenant(app, null, () => app.query(`UPDATE ${table} SET id = id`))).rejects.toThrow(/permission denied/);
    }
  });
});
