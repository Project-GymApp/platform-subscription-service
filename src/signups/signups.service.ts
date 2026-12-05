import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrganizationClient } from '../clients/organization.client';
import { requireAnswer } from '../clients/http';
import { ApiError } from '../common/errors/api-error';
import { type AppConfig, countrySettings } from '../config/app-config';
import type { EntityManager } from 'typeorm';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import { Metrics } from '../observability/metrics';
import { PlansService } from '../plans/plans.service';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import type { SignupDto } from './dto/signup.dto';
import type { SignupOptions } from './interfaces/signup-options.interface';
import type { SignupState } from './interfaces/signup-state.interface';

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
export const slugKey = (slug: string): string => slug.trim().toLowerCase();

/**
 * Sign-up: a gym joining before it exists (US1, FR-001-FR-008). Submitting
 * creates ONE row and one email request and nothing in any other service
 * (invariant 4: nothing for an unconfirmed address). Confirming starts the
 * setting-up that the worker carries out; it never runs inside this request.
 */
@Injectable()
export class SignupsService {
  /** Set by the worker module so `confirm` can start work at once (SC-002). */
  onConfirmed: () => void = () => undefined;

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly plans: PlansService,
    private readonly organization: OrganizationClient,
    private readonly outbox: OutboxService,
    private readonly limits: RateLimitService,
    private readonly metrics: Metrics,
    private readonly transaction: TenantTransaction,
  ) {}

  async options(): Promise<SignupOptions> {
    return {
      plans: await this.plans.offered(),
      countrySettings: countrySettings({ COUNTRY_SETTINGS: this.config.get('COUNTRY_SETTINGS', { infer: true }) }),
      terms: { version: this.config.get('TERMS_VERSION', { infer: true }), url: this.config.get('TERMS_URL', { infer: true }) },
    };
  }

  /**
   * Is this short code usable? Held by a live sign-up here, or unusable to
   * Organization (in use, reserved, malformed) -> false. Organization unable to
   * answer -> 503: never "available" on a guess.
   */
  async available(slug: string): Promise<boolean> {
    const held = await this.transaction.system((em) => this.held(em, slug));
    if (held) return false;
    const answer = requireAnswer(await this.organization.slugUsable(slug));
    return answer.outcome === 'ok' && answer.body.usable === true;
  }

  private async held(em: EntityManager, slug: string): Promise<boolean> {
    const rows: unknown[] = await em.query(`SELECT 1 FROM sign_ups WHERE slug_key = $1 AND state IN ('PENDING', 'SETTING_UP')`, [slugKey(slug)]);
    return rows.length > 0;
  }

  /** Records the sign-up and asks for its confirmation email. Nothing is created elsewhere. */
  async submit(input: SignupDto, source: string): Promise<void> {
    const plan = await this.plans.get(input.planId);
    if (!plan || plan.status !== 'OFFERED') throw ApiError.unprocessable('plan-not-offered', 'That plan is not offered');
    const country = countrySettings({ COUNTRY_SETTINGS: this.config.get('COUNTRY_SETTINGS', { infer: true }) });
    if (!country.some((c) => c.currency === input.currency && c.timezone === input.timezone)) {
      throw ApiError.unprocessable('country-setting-not-offered', 'That country setting is not offered');
    }
    if (input.termsVersion !== this.config.get('TERMS_VERSION', { infer: true })) {
      throw ApiError.unprocessable('terms-version-stale', 'The terms have changed; accept the current version');
    }
    // Before anything is held or sent: a throttled request costs nothing.
    const sourceHash = this.limits.hash(source);
    const emailHash = this.limits.hash(input.owner.email);
    await this.transaction.system((em) => this.limits.checkSignup(em, sourceHash, emailHash));
    if (!(await this.available(input.slug))) throw ApiError.conflict('slug-taken', 'That short code is not available');

    const token = randomBytes(32).toString('base64url');
    const ttlMs = this.config.get('SIGNUP_TTL_HOURS', { infer: true }) * 3_600_000;
    const expiresAt = new Date(Date.now() + ttlMs);
    try {
      await this.transaction.system(async (em) => {
        await em.query(
          `INSERT INTO sign_ups
             (id, state, slug, slug_key, gym_name, currency, timezone,
              owner_first_name, owner_last_name, owner_email, owner_document_type, owner_document_number,
              plan_id, period, terms_version, terms_accepted_at, confirmation_hash, expires_at, source_hash, email_hash)
           VALUES ($1, 'PENDING', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now(), $15, $16, $17, $18)`,
          [
            randomUUID(), input.slug.trim(), slugKey(input.slug), input.gymName.trim(), input.currency, input.timezone,
            input.owner.firstName.trim(), input.owner.lastName.trim(), input.owner.email.trim().toLowerCase(),
            input.owner.documentType, input.owner.documentNumber.trim(),
            input.planId, input.period, input.termsVersion, sha256(token), expiresAt, sourceHash, emailHash,
          ],
        );
        await this.outbox.requestDelivery(
          em,
          {
            type: 'SIGNUP_CONFIRMATION',
            to: input.owner.email.trim().toLowerCase(),
            variables: { gymName: input.gymName.trim(), gymSlug: input.slug.trim(), ownerFirstName: input.owner.firstName.trim() },
            capability: token,
            capabilityExpiresAt: expiresAt.toISOString(),
          },
          expiresAt,
        );
      });
    } catch (err) {
      // Two people submitting the same free short code at once: the hold index decides.
      if ((err as { code?: string }).code === '23505') throw ApiError.conflict('slug-taken', 'That short code is not available');
      throw err;
    }
    this.metrics.signUp('PENDING');
  }

  /**
   * Confirms by the emailed token. The first valid use starts setting up; a
   * repeat changes nothing and answers the current state (AS-7). Unknown,
   * expired and lapsed are one answer (R-611).
   */
  async confirm(token: string): Promise<SignupState> {
    const state = await this.transaction.system(async (em) => {
      const rows: { id: string; state: SignupState; expires_at: Date }[] = await em.query(
        'SELECT id, state, expires_at FROM sign_ups WHERE confirmation_hash = $1 FOR UPDATE',
        [sha256(token)],
      );
      const row = rows[0];
      if (!row || row.state === 'LAPSED') throw ApiError.gone('confirmation-invalid', 'This confirmation is not valid');
      if (row.state !== 'PENDING') return row.state;
      if (row.expires_at.getTime() <= Date.now()) {
        await em.query(`${LAPSE} WHERE id = $1`, [row.id]);
        this.metrics.signUp('LAPSED');
        throw ApiError.gone('confirmation-invalid', 'This confirmation is not valid');
      }
      await em.query(`UPDATE sign_ups SET state = 'SETTING_UP', confirmed_at = now(), next_attempt_at = NULL, updated_at = now() WHERE id = $1`, [row.id]);
      this.metrics.signUp('SETTING_UP');
      return 'SETTING_UP' as const;
    });
    if (state === 'SETTING_UP') this.onConfirmed();
    return state;
  }
}

/** The one UPDATE that lapses a sign-up and drops the owner's personal data (R-613). */
export const LAPSE = `UPDATE sign_ups SET state = 'LAPSED', owner_first_name = NULL, owner_last_name = NULL, owner_email = NULL,
  owner_document_type = NULL, owner_document_number = NULL, updated_at = now()`;
