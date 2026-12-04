import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';

/**
 * The only route to a database client (research R-002, isolation-pattern
 * piece 3).
 *
 * `withTenant()` opens a transaction and sets `virtue.tenant_id` with
 * `set_config(..., true)` as its first statement, so the setting is
 * transaction-local and cannot land in a throwaway implicit transaction - the
 * defect 002 found when its ORM acquired the connection before beginning.
 * `asSystem()` opens one with no tenant: every tenant-scoped table then reads
 * as empty, so it serves the tenantless tables, the outbox and readiness.
 *
 * The pool is never exported. Outside src/database only `withTenant` and
 * `asSystem` may be imported; the composition root alone also opens and closes
 * the pool (tests/architecture/db-access.spec.ts).
 */
export interface Tx {
  query<R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let pool: Pool | undefined;

export function openDatabase(connectionString: string): void {
  if (pool) return;
  pool = new Pool({ connectionString, max: 10 });
  // An idle client erroring (database restarted) must not crash the process;
  // the next checkout gets a fresh connection.
  pool.on('error', () => undefined);
}

export async function closeDatabase(): Promise<void> {
  const p = pool;
  pool = undefined;
  await p?.end();
}

export async function withTenant<T>(tenantId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  // Never guess which tenant was meant (isolation-pattern piece 4).
  if (!UUID.test(tenantId)) throw new Error('withTenant requires a tenant id');
  return transaction(tenantId, work);
}

export async function asSystem<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(null, work);
}

/**
 * Reads across gyms - and only reads: `virtue.platform = 'on'` admits a
 * SELECT-only policy on the tenant tables (migration 003). Tenantless tables
 * (`plans`, `sign_ups`, `outbox`) are written here as under `asSystem`. A write
 * to a gym's data goes through `withTenant(gym)`. Importable only by the two
 * workers and the operator lists (tests/architecture, eslint).
 */
export async function asPlatform<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(null, work, true);
}

async function transaction<T>(tenantId: string | null, work: (tx: Tx) => Promise<T>, platform = false): Promise<T> {
  if (!pool) throw new Error('database not opened');
  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');
    if (tenantId) await client.query("SELECT set_config('virtue.tenant_id', $1, true)", [tenantId]);
    if (platform) await client.query("SELECT set_config('virtue.platform', 'on', true)");
    // Only `query` reaches the work: it cannot release, commit or end the client.
    const tx: Tx = { query: (text, values) => client.query(text, values) };
    const result = await work(tx);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
