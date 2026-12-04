import { Injectable } from '@nestjs/common';
import { Counter, Registry } from 'prom-client';

/** No tenant label and no personal data (as 005-009). Labels are closed sets. */
@Injectable()
export class Metrics {
  readonly registry = new Registry();

  private readonly signUps = new Counter({
    name: 'subscription_signups_total',
    help: 'Sign-ups by the state they reached',
    labelNames: ['state'] as const,
    registers: [this.registry],
  });

  private readonly steps = new Counter({
    name: 'subscription_signup_steps_total',
    help: 'Sign-up steps by outcome',
    labelNames: ['step', 'outcome'] as const,
    registers: [this.registry],
  });

  private readonly changes = new Counter({
    name: 'subscription_changes_total',
    help: 'Subscription changes by kind',
    labelNames: ['kind'] as const,
    registers: [this.registry],
  });

  private readonly calls = new Counter({
    name: 'subscription_calls_total',
    help: 'Calls to another service by target and outcome',
    labelNames: ['target', 'outcome'] as const,
    registers: [this.registry],
  });

  private readonly events = new Counter({
    name: 'subscription_outbox_published_total',
    help: 'Outbox rows confirmed by the broker, by routing key',
    labelNames: ['routing_key'] as const,
    registers: [this.registry],
  });

  signUp(state: string): void {
    this.signUps.inc({ state });
  }

  step(step: string, outcome: 'done' | 'transient' | 'permanent'): void {
    this.steps.inc({ step, outcome });
  }

  change(kind: string): void {
    this.changes.inc({ kind });
  }

  call(target: 'organization' | 'people' | 'auth', outcome: 'ok' | 'refused' | 'unavailable'): void {
    this.calls.inc({ target, outcome });
  }

  published(routingKey: string): void {
    this.events.inc({ routing_key: routingKey });
  }

  scrape(): Promise<string> {
    return this.registry.metrics();
  }
}
