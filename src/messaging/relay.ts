import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { Logger, errorCode } from '../observability/logging';
import { outboundTraceparent } from '../observability/correlation';
import { Metrics } from '../observability/metrics';
import { Broker } from './broker';
import { OutboxCipher } from './outbox-cipher.service';
import type { DeliveryPayload } from './interfaces/delivery-payload.interface';
import { NOTIFICATION_EXCHANGE, SEND_ROUTING_KEY, SUBSCRIPTION_EXCHANGE } from './topology';

/**
 * Drains the outbox to the broker (research R-616, R-610). Events go in
 * occurrence order and are marked published only after the broker confirms;
 * at-least-once, so consumers deduplicate on eventId; a failure stops the pass
 * to keep order. A delivery request is decrypted, published with `expiration`
 * = the time left to the capability's expiry, and on the broker's confirm its
 * ciphertext is set to NULL - the row stays (no DELETE exists), the secret does
 * not. A row past its expiry is nulled unpublished.
 */
const BATCH = 100;

interface Row {
  id: string;
  tenant_id: string | null;
  kind: 'EVENT' | 'DELIVERY';
  routing_key: string;
  payload: unknown;
  payload_encrypted: Buffer | null;
  iv: Buffer | null;
  auth_tag: Buffer | null;
  expires_at: Date | null;
  occurred_at: Date;
}

@Injectable()
export class Relay {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly log = new Logger('relay');

  constructor(
    private readonly broker: Broker,
    private readonly cipher: OutboxCipher,
    private readonly metrics: Metrics,
    private readonly transaction: TenantTransaction,
  ) {}

  start(intervalMs: number): void {
    this.timer = setInterval(() => void this.drain(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** One pass. Never throws: a database or broker outage waits for the next. */
  async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.transaction.system(async (em) => {
        const rows: Row[] = await em.query(
          `SELECT id, tenant_id, kind, routing_key, payload, payload_encrypted, iv, auth_tag, expires_at, occurred_at
             FROM outbox
            WHERE published_at IS NULL AND (kind = 'EVENT' OR payload_encrypted IS NOT NULL)
            ORDER BY occurred_at LIMIT $1 FOR UPDATE SKIP LOCKED`,
          [BATCH],
        );
        for (const row of rows) {
          if (row.kind === 'DELIVERY' && row.expires_at && row.expires_at.getTime() <= Date.now()) {
            // An expired capability is worthless to its recipient and dangerous to keep.
            await em.query(
              'UPDATE outbox SET payload_encrypted = NULL, iv = NULL, auth_tag = NULL, published_at = now() WHERE id = $1',
              [row.id],
            );
            continue;
          }
          try {
            await this.publish(row);
          } catch {
            await em.query('UPDATE outbox SET attempts = attempts + 1 WHERE id = $1', [row.id]);
            return;
          }
          await em.query(
            `UPDATE outbox SET published_at = now(), payload_encrypted = NULL, iv = NULL, auth_tag = NULL WHERE id = $1`,
            [row.id],
          );
          this.metrics.published(row.routing_key);
        }
      });
    } catch (err) {
      this.log.warn('relay pass failed', { detail: errorCode(err) });
    } finally {
      this.running = false;
    }
  }

  private async publish(row: Row): Promise<void> {
    if (row.kind === 'EVENT') {
      await this.broker.publish(SUBSCRIPTION_EXCHANGE, row.routing_key, row.payload, { messageId: row.id });
      return;
    }
    const payload = JSON.parse(
      this.cipher.open({ ciphertext: row.payload_encrypted!, iv: row.iv!, authTag: row.auth_tag! }, row.id),
    ) as DeliveryPayload;
    // 005 C20: eventId is the row id; tenantId is null for the two SIGNUP_* types only.
    const envelope = {
      eventId: row.id,
      eventType: 'notification.message.send',
      eventVersion: 1,
      tenantId: null,
      occurredAt: row.occurred_at.toISOString(),
      actorType: 'SYSTEM',
      actorStaffId: null,
      traceparent: outboundTraceparent(),
      payload,
    };
    const ttlMs = row.expires_at ? row.expires_at.getTime() - Date.now() : undefined;
    await this.broker.publish(NOTIFICATION_EXCHANGE, SEND_ROUTING_KEY, envelope, {
      messageId: row.id,
      ...(ttlMs !== undefined ? { expiration: String(Math.max(1, Math.ceil(ttlMs))) } : {}),
    });
  }
}
