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

export const LAPSED: QueryDeepPartialEntity<SignUp> = {
  state: 'LAPSED',
  ownerFirstName: null,
  ownerLastName: null,
  ownerEmail: null,
  ownerDocumentType: null,
  ownerDocumentNumber: null,
  correctionHash: null,
  updatedAt: () => 'now()',
};

const secret = (): string => randomBytes(32).toString('base64url');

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

  async available(slug: string): Promise<boolean> {
    const held = await this.transaction.system((em) => this.held(em, slug));
    if (held) return false;
    const answer = requireAnswer(await this.organization.slugUsable(slug));
    if (answer.outcome !== 'ok') return false;
    try {
      return parseAs(SlugCheckDto, answer.body).usable;
    } catch {
      return false;
    }
  }

  private held(em: EntityManager, slug: string): Promise<boolean> {
    return em.existsBy(SignUp, { slugKey: slugKey(slug), state: In(['PENDING', 'SETTING_UP']) });
  }

  async submit(input: SignupDto, source: string): Promise<{ correction: string; expiresAt: Date }> {
    const plan = await this.plans.get(input.planId);
    if (!plan || plan.status !== 'OFFERED') throw ApiError.unprocessable('plan-not-offered', 'That plan is not offered');
    const country = countrySettings({ COUNTRY_SETTINGS: this.config.get('COUNTRY_SETTINGS', { infer: true }) });
    if (!country.some((c) => c.currency === input.currency && c.timezone === input.timezone)) {
      throw ApiError.unprocessable('country-setting-not-offered', 'That country setting is not offered');
    }
    if (input.termsVersion !== this.config.get('TERMS_VERSION', { infer: true })) {
      throw ApiError.unprocessable('terms-version-stale', 'The terms have changed; accept the current version');
    }
    if (input.privacyVersion !== this.config.get('PRIVACY_VERSION', { infer: true })) {
      throw ApiError.unprocessable('privacy-version-stale', 'The personal-data policy has changed; accept the current version');
    }
    const sourceHash = this.limits.hash(source);
    const emailHash = this.limits.hash(input.owner.email);
    await this.transaction.system((em) => this.limits.checkSignup(em, sourceHash, emailHash));
    if (!(await this.available(input.slug))) throw ApiError.conflict('slug-taken', 'That short code is not available');

    const token = secret();
    const correction = secret();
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
          privacyVersion: input.privacyVersion,
          confirmationHash: sha256(token),
          correctionHash: sha256(correction),
          expiresAt,
          sourceHash,
          emailHash,
        });
        await em.insert(SignUpMessage, { id: randomUUID(), signUpId: id, sourceHash, emailHash });
        await this.askConfirmation(em, {
          to: email,
          token,
          expiresAt,
          variables: { gymName: input.gymName.trim(), gymSlug: input.slug.trim(), ownerFirstName: input.owner.firstName.trim() },
        });
      });
    } catch (err) {
      if (pgCode(err) === '23505') throw ApiError.conflict('slug-taken', 'That short code is not available');
      throw err;
    }
    this.metrics.signUp('PENDING');
    return { correction, expiresAt };
  }

  async correct(correction: string, email: string | undefined, source: string): Promise<{ expiresAt: Date }> {
    return this.transaction.system(async (em) => {
      const row = await em.findOne(SignUp, { where: { correctionHash: sha256(correction) }, lock: { mode: 'pessimistic_write' } });
      if (!row || row.state !== 'PENDING' || row.expiresAt.getTime() <= Date.now()) {
        throw ApiError.gone('correction-closed', 'This sign-up can no longer be corrected');
      }
      const to = email?.toLowerCase() ?? row.ownerEmail!;
      const sourceHash = this.limits.hash(source);
      const emailHash = this.limits.hash(to);
      await this.limits.checkSignup(em, sourceHash, emailHash);
      const token = secret();
      await em.update(SignUp, { id: row.id }, { ownerEmail: to, emailHash, confirmationHash: sha256(token), updatedAt: () => 'now()' });
      await em.insert(SignUpMessage, { id: randomUUID(), signUpId: row.id, sourceHash, emailHash });
      await this.askConfirmation(em, {
        to,
        token,
        expiresAt: row.expiresAt,
        variables: { gymName: row.gymName, gymSlug: row.slug, ownerFirstName: row.ownerFirstName! },
      });
      return { expiresAt: row.expiresAt };
    });
  }

  private async askConfirmation(em: EntityManager, m: { to: string; token: string; expiresAt: Date; variables: Record<string, string> }): Promise<void> {
    await this.outbox.requestDelivery(
      em,
      { type: 'SIGNUP_CONFIRMATION', to: m.to, variables: m.variables, capability: m.token, capabilityExpiresAt: m.expiresAt.toISOString() },
      m.expiresAt,
    );
  }

  async state(token: string): Promise<{ status: SignupState; gymName: string }> {
    const row = await this.transaction.system((em) =>
      em.findOne(SignUp, { select: { id: true, state: true, gymName: true, expiresAt: true }, where: { confirmationHash: sha256(token) } }),
    );
    if (!row || row.state === 'LAPSED' || (row.state === 'PENDING' && row.expiresAt.getTime() <= Date.now())) {
      throw ApiError.gone('confirmation-invalid', 'This confirmation is not valid');
    }
    return { status: row.state, gymName: row.gymName };
  }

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
