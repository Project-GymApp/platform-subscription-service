import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import { Logger, errorCode } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { SignUp } from './entities/sign-up.entity';
import type { ClaimedSignup, Reason } from './interfaces/claimed-signup.interface';
import { SignupSteps } from './signup-steps.service';

const BACKOFF_S = [5, 30, 120, 600];
/** A claimed row is invisible to other workers for this long; a crash frees it after. */
const LEASE_S = 60;
const FAILED_MAIL_TTL_MS = 24 * 3_600_000;

/**
 * Claims confirmed sign-ups and drives each through SignupSteps. A transient
 * failure waits with jittered backoff; a refusal fails the sign-up for good,
 * tells the owner, and deletes nothing.
 */
@Injectable()
export class SignupWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;
  private again = false;
  private readonly log = new Logger('signup-worker');

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly steps: SignupSteps,
    private readonly outbox: OutboxService,
    private readonly transaction: TenantTransaction,
    private readonly metrics: Metrics,
  ) {}

  onApplicationBootstrap(): void {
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

  private async claim(): Promise<ClaimedSignup | undefined> {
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
      return row as ClaimedSignup;
    });
  }

  /** Runs steps until the sign-up is done, waiting, or failed. */
  private async run(first: ClaimedSignup): Promise<void> {
    let row = first;
    for (;;) {
      const outcome = await this.steps.next(row);
      if (outcome.kind === 'advanced') {
        if (outcome.done) return;
        row = outcome.row;
        continue;
      }
      if (outcome.kind === 'failed') return this.fail(row, outcome.reason);
      return this.wait(row);
    }
  }

  private async wait(row: ClaimedSignup): Promise<void> {
    const secs = BACKOFF_S[Math.min(row.attempts, BACKOFF_S.length - 1)];
    const jittered = secs * (0.8 + Math.random() * 0.4);
    // updated_at is NOT touched: a sign-up that cannot advance must look stuck.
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

  private async fail(row: ClaimedSignup, reason: Reason): Promise<void> {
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
