import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type EntityManager, In } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { OrganizationClient } from '../clients/organization.client';
import { SlugCheckDto } from '../clients/dto/slug-check.dto';
import { requireAnswer } from '../clients/http';
import { pgCode } from '../common/errors/pg-code';
import { ApiError } from '../common/errors/api-error';
import { parseAs } from '../common/validation/parse-as';
import { type AppConfig, countrySettings } from '../config/app-config';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import { Metrics } from '../observability/metrics';
import { PlansService } from '../plans/plans.service';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import type { SignupDto } from './dto/signup.dto';
import { SignUpMessage } from './entities/sign-up-message.entity';
import { SignUp } from './entities/sign-up.entity';
import { SignupWorker } from './signup.worker';
import type { SignupOptions } from './interfaces/signup-options.interface';
import type { SignupState } from './interfaces/signup-state.interface';

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
export const slugKey = (slug: string): string => slug.trim().toLowerCase();

/** What lapsing sets: the state, and the owner's personal data dropped. */
export const LAPSED: QueryDeepPartialEntity<SignUp> = {
  state: 'LAPSED',
  ownerFirstName: null,
  ownerLastName: null,
  ownerEmail: null,
  ownerDocumentType: null,
  ownerDocumentNumber: null,
  updatedAt: () => 'now()',
};

/**
 * Sign-up: a gym joining before it exists. Submitting
 * creates ONE row and one email request and nothing in any other service
 * - nothing for an unconfirmed address. Confirming starts the
 * setting-up that the worker carries out; it never runs inside this request.
 */
@Injectable()
export class SignupsService {
  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly plans: PlansService,
    private readonly organization: OrganizationClient,
    private readonly outbox: OutboxService,
    private readonly limits: RateLimitService,
    private readonly metrics: Metrics,
    private readonly transaction: TenantTransaction,
    private readonly worker: SignupWorker,
  ) {}

  async options(): Promise<SignupOptions> {
    return {
      plans: await this.plans.offered(),
      countrySettings: countrySettings({ COUNTRY_SETTINGS: this.config.get('COUNTRY_SETTINGS', { infer: true }) }),
      terms: { version: this.config.get('TERMS_VERSION', { infer: true }), url: this.config.get('TERMS_URL', { infer: true }) },
      privacy: { version: this.config.get('PRIVACY_VERSION', { infer: true }), url: this.config.get('PRIVACY_URL', { infer: true }) },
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
    if (answer.outcome !== 'ok') return false;
    // An answer that cannot be read is no proof the code is usable.
    try {
      return parseAs(SlugCheckDto, answer.body).usable;
    } catch {
      return false;
    }
  }

  private held(em: EntityManager, slug: string): Promise<boolean> {
    return em.existsBy(SignUp, { slugKey: slugKey(slug), state: In(['PENDING', 'SETTING_UP']) });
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
    const email = input.owner.email.trim().toLowerCase();
    try {
      await this.transaction.system(async (em) => {
        const id = randomUUID();
        await em.insert(SignUp, {
          id,
          state: 'PENDING',
          slug: input.slug.trim(),
          slugKey: slugKey(input.slug),
          gymName: input.gymName.trim(),
          currency: input.currency,
          timezone: input.timezone,
          ownerFirstName: input.owner.firstName.trim(),
          ownerLastName: input.owner.lastName.trim(),
          ownerEmail: email,
          ownerDocumentType: input.owner.documentType,
          ownerDocumentNumber: input.owner.documentNumber.trim(),
          planId: input.planId,
          period: input.period,
          termsVersion: input.termsVersion,
          termsAcceptedAt: () => 'now()',
          confirmationHash: sha256(token),
          expiresAt,
          sourceHash,
          emailHash,
        });
        await em.insert(SignUpMessage, { id: randomUUID(), signUpId: id, sourceHash, emailHash });
        await this.outbox.requestDelivery(
          em,
          {
            type: 'SIGNUP_CONFIRMATION',
            to: email,
            variables: { gymName: input.gymName.trim(), gymSlug: input.slug.trim(), ownerFirstName: input.owner.firstName.trim() },
            capability: token,
            capabilityExpiresAt: expiresAt.toISOString(),
          },
          expiresAt,
        );
      });
    } catch (err) {
      // Two people submitting the same free short code at once: the hold index decides.
      if (pgCode(err) === '23505') throw ApiError.conflict('slug-taken', 'That short code is not available');
      throw err;
    }
    this.metrics.signUp('PENDING');
  }

  /**
   * Confirms by the emailed token. The first valid use starts setting up; a
   * repeat changes nothing and answers the current state. Unknown,
   * expired and lapsed are one answer.
   */
  async confirm(token: string): Promise<SignupState> {
    const state = await this.transaction.system(async (em) => {
      const row = await em.findOne(SignUp, {
        select: { id: true, state: true, expiresAt: true },
        where: { confirmationHash: sha256(token) },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row || row.state === 'LAPSED') throw ApiError.gone('confirmation-invalid', 'This confirmation is not valid');
      if (row.state !== 'PENDING') return row.state;
      if (row.expiresAt.getTime() <= Date.now()) {
        await em.update(SignUp, { id: row.id }, LAPSED);
        this.metrics.signUp('LAPSED');
        throw ApiError.gone('confirmation-invalid', 'This confirmation is not valid');
      }
      await em.update(SignUp, { id: row.id }, { state: 'SETTING_UP', confirmedAt: () => 'now()', nextAttemptAt: null, updatedAt: () => 'now()' });
      this.metrics.signUp('SETTING_UP');
      return 'SETTING_UP' as const;
    });
    if (state === 'SETTING_UP') this.worker.kick();
    return state;
  }
}
