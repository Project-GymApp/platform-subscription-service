import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EntityManager, SelectQueryBuilder } from 'typeorm';
import { pgCode } from '../common/errors/pg-code';
import { ApiError } from '../common/errors/api-error';
import type { AppConfig } from '../config/app-config';
import { TenantTransaction } from '../database/tenant-transaction.service';
import type { ListSignupsDto } from './dto/list-signups.dto';
import { SignUp } from './entities/sign-up.entity';

/** Setting up and not advanced for STUCK_AFTER_MINUTES: derived by the database's clock, never stored. */
const STUCK = "(s.state = 'SETTING_UP' AND s.updated_at < now() - make_interval(mins => :stuckAfter))";

/**
 * Virtue sees sign-ups by state and resumes a stuck or failed one (FR-008).
 * Never shows the confirmation hash, nor owner fields already dropped.
 */
@Injectable()
export class SignupsOperatorService {
  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly transaction: TenantTransaction,
  ) {}

  async list(q: ListSignupsDto) {
    const limit = q.limit ?? 50;
    let after: [string, string] | undefined;
    if (q.cursor) {
      const [at, id] = Buffer.from(q.cursor, 'base64url').toString().split('|');
      if (!at || !id) throw ApiError.badRequest(['cursor']);
      after = [at, id];
    }
    const rows = await this.transaction.platform((em) => {
      const query = this.select(em);
      if (q.state) query.andWhere('s.state = :state', { state: q.state });
      if (q.stuck !== undefined) query.andWhere(`${STUCK} = :stuck`, { stuck: q.stuck === 'true' });
      if (after) query.andWhere('(s.created_at, s.id) < (CAST(:at AS timestamptz), CAST(:afterId AS uuid))', { at: after[0], afterId: after[1] });
      return withStuck(query.orderBy('s.createdAt', 'DESC').addOrderBy('s.id', 'DESC').limit(limit + 1));
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(view),
      nextCursor: rows.length > limit && last ? Buffer.from(`${last.row.createdAt.toISOString()}|${last.row.id}`).toString('base64url') : null,
    };
  }

  async get(id: string) {
    const found = await this.transaction.platform((em) => this.one(em, id));
    return found ? view(found) : undefined;
  }

  /** A failed or stuck sign-up tries again from the step it reached. The caller starts the worker. */
  async resume(id: string) {
    const found = await this.transaction.platform(async (em) => {
      const cur = await em.findOne(SignUp, { select: { id: true, state: true }, where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!cur) throw ApiError.notFound();
      if (cur.state !== 'FAILED' && cur.state !== 'SETTING_UP') throw ApiError.conflict('not-resumable', 'Only a failed or setting-up sign-up can be resumed');
      try {
        await em.update(SignUp, { id }, { state: 'SETTING_UP', failureReason: null, nextAttemptAt: null, attempts: 0, updatedAt: () => 'now()' });
      } catch (err) {
        // Its short code was taken by someone else while it was failed.
        if (pgCode(err) === '23505') throw ApiError.conflict('slug-taken', 'Its short code is held by another sign-up');
        throw err;
      }
      return this.one(em, id);
    });
    return view(found!);
  }

  private select(em: EntityManager): SelectQueryBuilder<SignUp> {
    return em
      .createQueryBuilder(SignUp, 's')
      .addSelect(STUCK, 'stuck')
      .setParameter('stuckAfter', this.config.get('STUCK_AFTER_MINUTES', { infer: true }));
  }

  private async one(em: EntityManager, id: string): Promise<Stuck | undefined> {
    return (await withStuck(this.select(em).where('s.id = :id', { id })))[0];
  }
}

interface Stuck {
  readonly row: SignUp;
  readonly stuck: boolean;
}

async function withStuck(query: SelectQueryBuilder<SignUp>): Promise<Stuck[]> {
  const { entities, raw } = await query.getRawAndEntities<{ stuck: boolean }>();
  return entities.map((row, i) => ({ row, stuck: raw[i].stuck }));
}

function view({ row: r, stuck }: Stuck) {
  return {
    id: r.id,
    state: r.state,
    step: r.step,
    stuck,
    slug: r.slug,
    gymName: r.gymName,
    currency: r.currency,
    timezone: r.timezone,
    planId: r.planId,
    period: r.period,
    attempts: r.attempts,
    failureReason: r.failureReason,
    tenantId: r.tenantId,
    staffId: r.staffId,
    termsVersion: r.termsVersion,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    confirmedAt: r.confirmedAt?.toISOString() ?? null,
    ...(r.ownerEmail
      ? {
          owner: {
            firstName: r.ownerFirstName,
            lastName: r.ownerLastName,
            email: r.ownerEmail,
            documentType: r.ownerDocumentType,
            documentNumber: r.ownerDocumentNumber,
          },
        }
      : {}),
  };
}
