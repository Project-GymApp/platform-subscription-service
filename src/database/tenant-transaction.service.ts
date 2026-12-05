import { Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DataSource, type EntityManager } from 'typeorm';

/**
 * The only route to the database (research R-702, isolation-pattern piece 3).
 *
 * `run()` opens one transaction on one connection and, as its first statement,
 * sets `virtue.tenant_id` with `set_config(..., true)` - transaction-local, so
 * it cannot outlive the transaction or land outside it. The work receives that
 * transaction's EntityManager and nothing else; every repository and query
 * builder it takes from it runs on the same connection, under the policy.
 *
 * `system()` opens one with no tenant: every tenant-scoped table then reads as
 * empty, so it reaches only the tables belonging to no gym: `plans`,
 * `sign_ups` and `outbox`.
 *
 * `platform()` reads across gyms - and only reads: `virtue.platform = 'on'`
 * admits the SELECT-only policy on the tenant tables (migration 003). The
 * tables belonging to no gym are written as under `system()`; a write to a
 * gym's data goes through `run(gym)`. Only the two workers and readiness use it.
 *
 * Nothing else in the service may obtain a connection, a data source or a
 * repository (tests/architecture/db-access.spec.ts).
 */
@Injectable()
export class TenantTransaction {
  constructor(private readonly dataSource: DataSource) {}

  async run<T>(tenantId: string, work: (em: EntityManager) => Promise<T>): Promise<T> {
    // Never guess which tenant was meant (isolation-pattern piece 4).
    if (!isUUID(tenantId, 'loose')) throw new Error('a tenant transaction requires a tenant id');
    return this.open(async (em) => {
      await em.query("SELECT set_config('virtue.tenant_id', $1, true)", [tenantId]);
      return work(em);
    });
  }

  async system<T>(work: (em: EntityManager) => Promise<T>): Promise<T> {
    return this.open(work);
  }

  async platform<T>(work: (em: EntityManager) => Promise<T>): Promise<T> {
    return this.open(async (em) => {
      await em.query("SELECT set_config('virtue.platform', 'on', true)");
      return work(em);
    });
  }

  private async open<T>(work: (em: EntityManager) => Promise<T>): Promise<T> {
    // Until the database has been reached once (research R-703); answered as
    // any database failure always has been.
    if (!this.dataSource.isInitialized) throw new Error('database not available');
    return this.dataSource.transaction(work);
  }
}
