import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthClient } from '../clients/auth.client';
import { CreatedGymDto } from '../clients/dto/created-gym.dto';
import { CreatedOwnerDto } from '../clients/dto/created-owner.dto';
import { OrganizationClient } from '../clients/organization.client';
import { PeopleClient } from '../clients/people.client';
import type { Answer } from '../clients/interfaces/answer.interface';
import { problemSlug } from '../clients/http';
import { parseAs } from '../common/validation/parse-as';
import type { AppConfig } from '../config/app-config';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { Logger, errorCode } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { SignUp } from './entities/sign-up.entity';
import type { ClaimedSignup, Reason, Step, StepOutcome } from './interfaces/claimed-signup.interface';

const STEP_NAME: Record<Step, string> = {
  NONE: 'create-gym',
  TENANT_CREATED: 'create-owner',
  OWNER_CREATED: 'create-access',
  ACCESS_CREATED: 'subscribe',
  SUBSCRIBED: 'complete-gym',
};

/**
 * The five steps of setting up a confirmed sign-up:
 *
 *   NONE -> TENANT_CREATED -> OWNER_CREATED -> ACCESS_CREATED -> SUBSCRIBED -> DONE
 *          Organization     People           Auth            here       Organization
 *
 * One call per step, never inside a transaction; the step is recorded in its
 * own transaction after the call returns, so an interruption resumes from the
 * last step recorded. Every step is idempotent at its owner, so repeating one
 * creates nothing twice.
 */
@Injectable()
export class SignupSteps {
  private readonly log = new Logger('signup-worker');

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly organization: OrganizationClient,
    private readonly people: PeopleClient,
    private readonly auth: AuthClient,
    private readonly subscriptions: SubscriptionsService,
    private readonly transaction: TenantTransaction,
    private readonly metrics: Metrics,
  ) {}

  /** Runs the row's next step. Never throws. */
  async next(row: ClaimedSignup): Promise<StepOutcome> {
    try {
      switch (row.step) {
        case 'NONE': {
          const a = await this.organization.createGym(row.id, { slug: row.slug, name: row.gymName, currency: row.currency, timezone: row.timezone });
          if (a.outcome !== 'ok') return this.classify('create-gym', a, true);
          // An answer without the new gym is a refusal: nothing to carry on with.
          const created = answerAs(CreatedGymDto, a.body);
          if (!created) return this.classify('create-gym', { ...a, outcome: 'refused' }, false);
          const { tenantId } = created;
          return this.record(row, 'TENANT_CREATED', { tenantId });
        }
        case 'TENANT_CREATED': {
          const a = await this.people.createOwner(row.id, row.tenantId!, {
            documentType: row.ownerDocumentType!,
            documentNumber: row.ownerDocumentNumber!,
            firstName: row.ownerFirstName!,
            lastName: row.ownerLastName!,
            email: row.ownerEmail!,
            positionName: this.config.get('OWNER_POSITION', { infer: true }),
          });
          if (a.outcome !== 'ok') return this.classify('create-owner', a, false);
          const owner = answerAs(CreatedOwnerDto, a.body);
          if (!owner) return this.classify('create-owner', { ...a, outcome: 'refused' }, false);
          const { staffId } = owner;
          return this.record(row, 'OWNER_CREATED', { staffId });
        }
        case 'OWNER_CREATED': {
          const a = await this.auth.createAccess(row.tenantId!, row.staffId!, row.ownerEmail!, row.ownerFirstName!);
          if (a.outcome !== 'ok') return this.classify('create-access', a, false);
          return this.record(row, 'ACCESS_CREATED', {});
        }
        case 'ACCESS_CREATED': {
          // Not a call: this service's own write. A plan withdrawn since submit is still honoured.
          await this.subscriptions.activate(row.tenantId!, row.planId, row.period, { type: 'SIGNUP' }, {
            requireOffered: false,
            terms: { version: row.termsVersion, acceptedAt: row.termsAcceptedAt },
          });
          return this.record(row, 'SUBSCRIBED', {});
        }
        case 'SUBSCRIBED': {
          const a = await this.organization.completeGym(row.id, row.tenantId!, row.staffId!);
          if (a.outcome !== 'ok') return this.classify('complete-gym', a, false);
          await this.transaction.system((em) =>
            em.update(SignUp, { id: row.id }, {
              state: 'DONE',
              step: 'DONE',
              nextAttemptAt: null,
              updatedAt: () => 'now()',
              ownerFirstName: null,
              ownerLastName: null,
              ownerEmail: null,
              ownerDocumentType: null,
              ownerDocumentNumber: null,
            }),
          );
          this.metrics.step('complete-gym', 'done');
          this.metrics.signUp('DONE');
          return { kind: 'advanced', row, done: true };
        }
      }
    } catch (err) {
      // Our own database failed: nothing was decided, so try again later.
      this.log.warn('sign-up step failed locally', { detail: errorCode(err) });
      return { kind: 'wait' };
    }
  }

  private async record(row: ClaimedSignup, step: Step, set: { tenantId?: string; staffId?: string }): Promise<StepOutcome> {
    await this.transaction.system((em) =>
      em.update(SignUp, { id: row.id }, { step, ...set, attempts: 0, nextAttemptAt: null, updatedAt: () => 'now()' }),
    );
    this.metrics.step(STEP_NAME[row.step], 'done');
    return {
      kind: 'advanced',
      row: { ...row, step, attempts: 0, tenantId: set.tenantId ?? row.tenantId, staffId: set.staffId ?? row.staffId },
      done: false,
    };
  }

  /** transient -> wait; a refusal -> fail for good with the closed reason. */
  private classify(step: string, a: Answer, isCreateGym: boolean): { kind: 'failed'; reason: Reason } | { kind: 'wait' } {
    if (a.outcome === 'transient') {
      this.metrics.step(step, 'transient');
      return { kind: 'wait' };
    }
    this.metrics.step(step, 'permanent');
    if (isCreateGym && a.status === 409) return { kind: 'failed', reason: 'SLUG_TAKEN' };
    if (isCreateGym && (a.status === 400 || a.status === 422)) return { kind: 'failed', reason: 'INVALID_SETTINGS' };
    this.log.warn('sign-up step refused', { detail: `${step}:${a.status}:${problemSlug(a.body) ?? ''}` });
    return { kind: 'failed', reason: 'REFUSED' };
  }
}

/** A peer's answer as its DTO, or undefined when it does not read as one. */
function answerAs<T extends object>(dto: new () => T, body: unknown): T | undefined {
  try {
    return parseAs(dto, body);
  } catch {
    return undefined;
  }
}
