import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthClient } from '../clients/auth.client';
import { OrganizationClient } from '../clients/organization.client';
import { PeopleClient } from '../clients/people.client';
import type { Answer } from '../clients/interfaces/answer.interface';
import { problemSlug } from '../clients/http';
import type { AppConfig } from '../config/app-config';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import { Logger, errorCode } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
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
type Step = 'NONE' | 'TENANT_CREATED' | 'OWNER_CREATED' | 'ACCESS_CREATED' | 'SUBSCRIBED';
type Reason = 'SLUG_TAKEN' | 'INVALID_SETTINGS' | 'REFUSED';

interface Row {
  id: string;
  step: Step;
  attempts: number;
  slug: string;
  gym_name: string;
  currency: string;
  timezone: string;
  owner_first_name: string;
  owner_last_name: string;
  owner_email: string;
  owner_document_type: string;
  owner_document_number: string;
  plan_id: string;
  period: 'MONTHLY' | 'YEARLY';
  terms_version: string;
  terms_accepted_at: Date;
  tenant_id: string | null;
  staff_id: string | null;
}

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
      const [rows]: [Row[], number] = await em.query(
        `UPDATE sign_ups SET next_attempt_at = now() + make_interval(secs => $1)
          WHERE id = (SELECT id FROM sign_ups
                       WHERE state = 'SETTING_UP' AND (next_attempt_at IS NULL OR next_attempt_at <= now())
                       ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id, step, attempts, slug, gym_name, currency, timezone, owner_first_name, owner_last_name, owner_email,
                  owner_document_type, owner_document_number, plan_id, period, terms_version, terms_accepted_at, tenant_id, staff_id`,
        [LEASE_S],
      );
      return rows[0];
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
          const a = await this.organization.createGym(row.id, { slug: row.slug, name: row.gym_name, currency: row.currency, timezone: row.timezone });
          if (a.outcome !== 'ok') return this.classify('create-gym', a, true);
          const tenantId = a.body.tenantId;
          if (typeof tenantId !== 'string') return this.classify('create-gym', { ...a, outcome: 'refused' }, false);
          return this.record(row, 'TENANT_CREATED', { tenant_id: tenantId });
        }
        case 'TENANT_CREATED': {
          const a = await this.people.createOwner(row.id, row.tenant_id!, {
            documentType: row.owner_document_type,
            documentNumber: row.owner_document_number,
            firstName: row.owner_first_name,
            lastName: row.owner_last_name,
            email: row.owner_email,
            positionName: this.config.get('OWNER_POSITION', { infer: true }),
          });
          if (a.outcome !== 'ok') return this.classify('create-owner', a, false);
          const staffId = a.body.staffId;
          if (typeof staffId !== 'string') return this.classify('create-owner', { ...a, outcome: 'refused' }, false);
          return this.record(row, 'OWNER_CREATED', { staff_id: staffId });
        }
        case 'OWNER_CREATED': {
          const a = await this.auth.createAccess(row.tenant_id!, row.staff_id!, row.owner_email, row.owner_first_name);
          if (a.outcome !== 'ok') return this.classify('create-access', a, false);
          return this.record(row, 'ACCESS_CREATED', {});
        }
        case 'ACCESS_CREATED': {
          // Not a call: this service's own write. A plan withdrawn since submit is still honoured.
          await this.subscriptions.activate(row.tenant_id!, row.plan_id, row.period, { type: 'SIGNUP' }, {
            requireOffered: false,
            terms: { version: row.terms_version, acceptedAt: row.terms_accepted_at },
          });
          return this.record(row, 'SUBSCRIBED', {});
        }
        case 'SUBSCRIBED': {
          const a = await this.organization.completeGym(row.id, row.tenant_id!, row.staff_id!);
          if (a.outcome !== 'ok') return this.classify('complete-gym', a, false);
          await this.transaction.system((em) =>
            em.query(
              `UPDATE sign_ups SET state = 'DONE', step = 'DONE', next_attempt_at = NULL, updated_at = now(),
                      owner_first_name = NULL, owner_last_name = NULL, owner_email = NULL,
                      owner_document_type = NULL, owner_document_number = NULL
                WHERE id = $1`,
              [row.id],
            ),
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

  private async record(row: Row, step: Step, set: { tenant_id?: string; staff_id?: string }) {
    await this.transaction.system((em) =>
      em.query(
        `UPDATE sign_ups SET step = $2, tenant_id = COALESCE($3, tenant_id), staff_id = COALESCE($4, staff_id),
                attempts = 0, next_attempt_at = NULL, updated_at = now() WHERE id = $1`,
        [row.id, step, set.tenant_id ?? null, set.staff_id ?? null],
      ),
    );
    this.metrics.step(STEP_NAME[row.step], 'done');
    return {
      kind: 'advanced' as const,
      row: { ...row, step, attempts: 0, tenant_id: set.tenant_id ?? row.tenant_id, staff_id: set.staff_id ?? row.staff_id },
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
      em.query(`UPDATE sign_ups SET attempts = attempts + 1, next_attempt_at = now() + make_interval(secs => $2) WHERE id = $1`, [row.id, jittered]),
    );
  }

  private async fail(row: Row, reason: Reason): Promise<void> {
    await this.transaction.system(async (em) => {
      await em.query(
        `UPDATE sign_ups SET state = 'FAILED', failure_reason = $2, next_attempt_at = NULL, updated_at = now() WHERE id = $1`,
        [row.id, reason],
      );
      await this.outbox.requestDelivery(
        em,
        {
          type: 'SIGNUP_FAILED',
          to: row.owner_email,
          variables: { gymName: row.gym_name, gymSlug: row.slug, ownerFirstName: row.owner_first_name, reason },
        },
        new Date(Date.now() + FAILED_MAIL_TTL_MS),
      );
    });
    this.metrics.signUp('FAILED');
  }
}

const STEP_NAME: Record<Step, string> = {
  NONE: 'create-gym',
  TENANT_CREATED: 'create-owner',
  OWNER_CREATED: 'create-access',
  ACCESS_CREATED: 'subscribe',
  SUBSCRIBED: 'complete-gym',
};
