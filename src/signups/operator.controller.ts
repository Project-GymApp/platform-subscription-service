import { Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IsBooleanString, IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiError } from '../common/errors/api-error';
import type { AppConfig } from '../config/app-config';
import { asPlatform } from '../database/db';
import { OperatorOnly } from '../common/decorators/operator-only.decorator';
import { SignupWorker } from './worker';

/**
 * Virtue sees sign-ups by state and resumes a stuck or failed one (FR-008).
 * "Stuck" is derived - setting up and not advanced for STUCK_AFTER_MINUTES - not
 * stored. Never shows the confirmation hash, nor owner fields already dropped.
 */
class ListQuery {
  @IsOptional() @IsIn(['PENDING', 'SETTING_UP', 'DONE', 'FAILED', 'LAPSED']) state?: string;
  @IsOptional() @IsBooleanString() stuck?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsString() cursor?: string;
}

interface Row {
  id: string;
  state: string;
  step: string;
  slug: string;
  gym_name: string;
  currency: string;
  timezone: string;
  plan_id: string;
  period: string;
  attempts: number;
  failure_reason: string | null;
  tenant_id: string | null;
  staff_id: string | null;
  terms_version: string;
  owner_first_name: string | null;
  owner_last_name: string | null;
  owner_email: string | null;
  owner_document_type: string | null;
  owner_document_number: string | null;
  created_at: Date;
  updated_at: Date;
  expires_at: Date;
  confirmed_at: Date | null;
  stuck: boolean;
}

const COLUMNS = `id, state, step, slug, gym_name, currency, timezone, plan_id, period, attempts, failure_reason, tenant_id, staff_id,
  terms_version, owner_first_name, owner_last_name, owner_email, owner_document_type, owner_document_number,
  created_at, updated_at, expires_at, confirmed_at,
  (state = 'SETTING_UP' AND updated_at < now() - make_interval(mins => $1)) AS stuck`;

const view = (r: Row) => ({
  id: r.id,
  state: r.state,
  step: r.step,
  stuck: r.stuck,
  slug: r.slug,
  gymName: r.gym_name,
  currency: r.currency,
  timezone: r.timezone,
  planId: r.plan_id,
  period: r.period,
  attempts: r.attempts,
  failureReason: r.failure_reason,
  tenantId: r.tenant_id,
  staffId: r.staff_id,
  termsVersion: r.terms_version,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
  expiresAt: r.expires_at.toISOString(),
  confirmedAt: r.confirmed_at?.toISOString() ?? null,
  ...(r.owner_email
    ? {
        owner: {
          firstName: r.owner_first_name,
          lastName: r.owner_last_name,
          email: r.owner_email,
          documentType: r.owner_document_type,
          documentNumber: r.owner_document_number,
        },
      }
    : {}),
});

@Controller('operator/v1/signups')
@OperatorOnly()
export class OperatorSignupsController {
  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly worker: SignupWorker,
  ) {}

  @Get()
  async list(@Query() q: ListQuery) {
    const limit = q.limit ?? 50;
    const stuckAfter = this.config.get('STUCK_AFTER_MINUTES', { infer: true });
    let after: [string, string] | undefined;
    if (q.cursor) {
      const [at, id] = Buffer.from(q.cursor, 'base64url').toString().split('|');
      if (!at || !id) throw ApiError.badRequest(['cursor']);
      after = [at, id];
    }
    const rows = await asPlatform(async (tx) =>
      (
        await tx.query<Row>(
          `SELECT * FROM (SELECT ${COLUMNS} FROM sign_ups) s
            WHERE ($2::text IS NULL OR state = $2)
              AND ($3::boolean IS NULL OR stuck = $3)
              AND ($4::timestamptz IS NULL OR (created_at, id) < ($4::timestamptz, $5::uuid))
            ORDER BY created_at DESC, id DESC LIMIT $6`,
          [stuckAfter, q.state ?? null, q.stuck === undefined ? null : q.stuck === 'true', after?.[0] ?? null, after?.[1] ?? null, limit + 1],
        )
      ).rows,
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(view),
      nextCursor: rows.length > limit && last ? Buffer.from(`${last.created_at.toISOString()}|${last.id}`).toString('base64url') : null,
    };
  }

  @Get(':id')
  async get(@Param('id', new ParseUUIDPipe()) id: string) {
    const stuckAfter = this.config.get('STUCK_AFTER_MINUTES', { infer: true });
    const { rows } = await asPlatform((tx) => tx.query<Row>(`SELECT ${COLUMNS} FROM sign_ups WHERE id = $2`, [stuckAfter, id]));
    if (!rows[0]) throw ApiError.notFound();
    return view(rows[0]);
  }

  /** A failed or stuck sign-up tries again from the step it reached, now. */
  @Post(':id/resume')
  @HttpCode(200)
  async resume(@Param('id', new ParseUUIDPipe()) id: string) {
    const stuckAfter = this.config.get('STUCK_AFTER_MINUTES', { infer: true });
    const row = await asPlatform(async (tx) => {
      const cur = await tx.query<{ state: string }>('SELECT state FROM sign_ups WHERE id = $1 FOR UPDATE', [id]);
      if (!cur.rows[0]) throw ApiError.notFound();
      if (cur.rows[0].state !== 'FAILED' && cur.rows[0].state !== 'SETTING_UP') throw ApiError.conflict('not-resumable', 'Only a failed or setting-up sign-up can be resumed');
      try {
        await tx.query(
          `UPDATE sign_ups SET state = 'SETTING_UP', failure_reason = NULL, next_attempt_at = NULL, attempts = 0, updated_at = now() WHERE id = $1`,
          [id],
        );
      } catch (err) {
        // Its short code was taken by someone else while it was failed.
        if ((err as { code?: string }).code === '23505') throw ApiError.conflict('slug-taken', 'Its short code is held by another sign-up');
        throw err;
      }
      return (await tx.query<Row>(`SELECT ${COLUMNS} FROM sign_ups WHERE id = $2`, [stuckAfter, id])).rows[0];
    });
    this.worker.kick();
    return view(row);
  }
}

@Module({ controllers: [OperatorSignupsController] })
export class OperatorSignupsModule {}
