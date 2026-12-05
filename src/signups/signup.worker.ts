import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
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
import { OutboxService } from '../messaging/outbox.service';
import { Logger, errorCode } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { SignUp } from './entities/sign-up.entity';
import { SignupsService } from './signups.service';

/**
 * Carries a confirmed sign-up through its five steps (research R-604):
 *
 *   NONE -> TENANT_CREATED -> OWNER_CREATED -> ACCESS_CREATED -> SUBSCRIBED -> DONE
 *           C27             C31              C32              here          C28
 *
 * One call per step, never inside a transaction; the step is recorded in its
 * own transaction after the call returns, so an interruption resumes from the
 * last step recorded. Every step is idempotent at its owner, so repeating one
 * creates nothing twice. A transient failure waits with jittered backoff; a
 * refusal fails the sign-up for good, tells the owner, and deletes nothing.
 */
type Step = Exclude<SignUp['step'], 'DONE'>;
type Reason = NonNullable<SignUp['failureReason']>;

/** A claimed sign-up: setting up, so its owner fields are still there and its step is not DONE. */
type Row = SignUp & { step: Step };

const BACKOFF_S = [5, 30, 120, 600];
/** A claimed row is invisible to other workers for this long; a crash frees it after. */
const LEASE_S = 60;
const FAILED_MAIL_TTL_MS = 24 * 3_600_000;

@Injectable()
export class SignupWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;
  private again = false;
  private readonly log = new Logger('signup-worker');

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly organization: OrganizationClient,
    private readonly people: PeopleClient,
    private readonly auth: AuthClient,
    private readonly subscriptions: SubscriptionsService,
    private readonly signups: SignupsService,
    private readonly outbox: OutboxService,
    private readonly transaction: TenantTransaction,
    private readonly metrics: Metrics,
  ) {}

  onApplicationBootstrap(): void {
    this.signups.onConfirmed = () => this.kick();
    this.timer = setInterval(() => this.kick(), this.config.get('WORKER_POLL_MS', { infer: true }));
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Starts a pass now unless one is running (which then runs once more). */
  kick(): void {
    void this.drain();
  }

  /** Works through every sign-up that is due, then returns. Never throws. */
  async drain(): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.again = false;
        for (let row = await this.claim(); row; row = await this.claim()) await this.run(row);
      } while (this.again);
    } catch (err) {
      this.log.warn('worker pass failed', { detail: errorCode(err) });
    } finally {
      this.running = false;
    }
  }

  private async claim(): Promise<Row | undefined> {
    return this.transaction.system(async (em) => {
      const row = await em
        .createQueryBuilder(SignUp, 's')
        .where("s.state = 'SETTING_UP'")
        .andWhere('(s.nextAttemptAt IS NULL OR s.nextAttemptAt <= now())')
        .orderBy('s.createdAt')
        .limit(1)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getOne();
      if (!row) return undefined;
      await em
        .createQueryBuilder()
        .update(SignUp)
        .set({ nextAttemptAt: () => 'now() + make_interval(secs => :lease)' })
        .where('id = :id', { id: row.id })
        .setParameter('lease', LEASE_S)
        .execute();
      return row as Row;
    });
  }

  /** Runs steps until the sign-up is done, waiting, or failed. */
  private async run(first: Row): Promise<void> {
    let row = first;
    for (;;) {
      const outcome = await this.next(row);
      if (outcome.kind === 'advanced') {
        if (outcome.done) return;
        row = outcome.row;
        continue;
      }
      if (outcome.kind === 'failed') return this.fail(row, outcome.reason);
      return this.wait(row);
    }
  }

  private async next(row: Row): Promise<
    { kind: 'advanced'; row: Row; done: boolean } | { kind: 'failed'; reason: Reason } | { kind: 'wait' }
  > {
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

  private async record(row: Row, step: Step, set: { tenantId?: string; staffId?: string }) {
    await this.transaction.system((em) =>
      em.update(SignUp, { id: row.id }, { step, ...set, attempts: 0, nextAttemptAt: null, updatedAt: () => 'now()' }),
    );
    this.metrics.step(STEP_NAME[row.step], 'done');
    return {
      kind: 'advanced' as const,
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

  private async wait(row: Row): Promise<void> {
    const secs = BACKOFF_S[Math.min(row.attempts, BACKOFF_S.length - 1)];
    const jittered = secs * (0.8 + Math.random() * 0.4);
    // updated_at is NOT touched: a sign-up that cannot advance must look stuck (FR-008).
    await this.transaction.system((em) =>
      em
        .createQueryBuilder()
        .update(SignUp)
        .set({ attempts: () => 'attempts + 1', nextAttemptAt: () => 'now() + make_interval(secs => :secs)' })
        .where('id = :id', { id: row.id })
        .setParameter('secs', jittered)
        .execute(),
    );
  }

  private async fail(row: Row, reason: Reason): Promise<void> {
    await this.transaction.system(async (em) => {
      await em.update(SignUp, { id: row.id }, { state: 'FAILED', failureReason: reason, nextAttemptAt: null, updatedAt: () => 'now()' });
      await this.outbox.requestDelivery(
        em,
        {
          type: 'SIGNUP_FAILED',
          to: row.ownerEmail!,
          variables: { gymName: row.gymName, gymSlug: row.slug, ownerFirstName: row.ownerFirstName!, reason },
        },
        new Date(Date.now() + FAILED_MAIL_TTL_MS),
      );
    });
    this.metrics.signUp('FAILED');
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

const STEP_NAME: Record<Step, string> = {
  NONE: 'create-gym',
  TENANT_CREATED: 'create-owner',
  OWNER_CREATED: 'create-access',
  ACCESS_CREATED: 'subscribe',
  SUBSCRIBED: 'complete-gym',
};
