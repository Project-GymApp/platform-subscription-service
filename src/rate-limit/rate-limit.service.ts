import { createHmac } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EntityManager } from 'typeorm';
import { ApiError } from '../common/errors/api-error';
import type { AppConfig } from '../config/app-config';

/**
 * RateLimitService on the public surface (FR-007, research R-612).
 *
 * Sign-up submissions are counted from rows already stored - no cache, no extra
 * store - by keyed hash, so no raw address or source is kept for it. The two
 * public reads use an in-process window per source: a second instance doubles
 * the ceiling, which is accepted (ponytail: a shared store only if it is
 * abused).
 */
const HOUR_MS = 3_600_000;
const READS_PER_HOUR = 300;

@Injectable()
export class RateLimitService {
  private readonly reads = new Map<string, number[]>();

  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  /** A stable keyed hash: the same value always maps to the same digest, and the digest names nobody. */
  hash(value: string): string {
    return createHmac('sha256', this.config.get('RATE_LIMIT_KEY', { infer: true })).update(value.trim().toLowerCase()).digest('hex');
  }

  /** Throws 429 when this source or this email has submitted too many sign-ups in the last hour. */
  async checkSignup(em: EntityManager, sourceHash: string, emailHash: string): Promise<void> {
    const perSource = this.config.get('SIGNUPS_PER_SOURCE_HOUR', { infer: true });
    const perEmail = this.config.get('SIGNUPS_PER_EMAIL_HOUR', { infer: true });
    // Raw SQL (R-705): two filtered counts over the same hour in one pass, which the query builder has no form for.
    const rows: { by_source: string; by_email: string }[] = await em.query(
      `SELECT count(*) FILTER (WHERE source_hash = $1) AS by_source,
              count(*) FILTER (WHERE email_hash = $2)  AS by_email
         FROM sign_ups WHERE created_at > now() - interval '1 hour'`,
      [sourceHash, emailHash],
    );
    if (Number(rows[0].by_source) >= perSource || Number(rows[0].by_email) >= perEmail) throw ApiError.tooManyRequests(3600);
  }

  /** The window for the two public reads. Throws 429 over the ceiling. */
  checkRead(source: string, now = Date.now()): void {
    const key = this.hash(source);
    const recent = (this.reads.get(key) ?? []).filter((t) => t > now - HOUR_MS);
    if (recent.length >= READS_PER_HOUR) throw ApiError.tooManyRequests(Math.ceil((recent[0] + HOUR_MS - now) / 1000));
    recent.push(now);
    this.reads.set(key, recent);
    // Keep the map from growing without bound: forget sources idle for an hour.
    if (this.reads.size > 10_000) for (const [k, v] of this.reads) if (v[v.length - 1] <= now - HOUR_MS) this.reads.delete(k);
  }
}
