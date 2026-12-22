import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { Logger, errorCode } from '../observability/logging';
import { outboundTraceparent } from '../observability/correlation';
import { Metrics } from '../observability/metrics';
import { Broker } from './broker';
import { Outbox } from './entities/outbox.entity';
import { OutboxCipher } from './outbox-cipher.service';
import type { DeliveryPayload } from './interfaces/delivery-payload.interface';
import { NOTIFICATION_EXCHANGE, SEND_ROUTING_KEY, SUBSCRIPTION_EXCHANGE } from './topology';

const BATCH = 100;

const SPENT = { payloadEncrypted: null, iv: null, authTag: null, publishedAt: () => 'now()' };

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

  async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.transaction.system(async (em) => {
        const rows = await em
          .createQueryBuilder(Outbox, 'o')
          .where('o.publishedAt IS NULL')
          .andWhere("(o.kind = 'EVENT' OR o.payloadEncrypted IS NOT NULL)")
          .orderBy('o.occurredAt')
          .limit(BATCH)
          .setLock('pessimistic_write')
          .setOnLocked('skip_locked')
          .getMany();
        for (const row of rows) {
          if (row.kind === 'DELIVERY' && row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
            await em.update(Outbox, { id: row.id }, SPENT);
            continue;
          }
          try {
            await this.publish(row);
          } catch {
            await em.update(Outbox, { id: row.id }, { attempts: () => 'attempts + 1' });
            return;
          }
          await em.update(Outbox, { id: row.id }, SPENT);
          this.metrics.published(row.routingKey);
        }
      });
    } catch (err) {
      this.log.warn('relay pass failed', { detail: errorCode(err) });
    } finally {
      this.running = false;
    }
  }

  private async publish(row: Outbox): Promise<void> {
    if (row.kind === 'EVENT') {
      await this.broker.publish(SUBSCRIPTION_EXCHANGE, row.routingKey, row.payload, { messageId: row.id });
      return;
    }
    const payload = JSON.parse(
      this.cipher.open({ ciphertext: row.payloadEncrypted!, iv: row.iv!, authTag: row.authTag! }, row.id),
    ) as DeliveryPayload;
    const envelope = {
      eventId: row.id,
      eventType: 'notification.message.send',
      eventVersion: 1,
      tenantId: null,
      occurredAt: row.occurredAt.toISOString(),
      actorType: 'SYSTEM',
      actorStaffId: null,
      traceparent: outboundTraceparent(),
      payload,
    };
    const ttlMs = row.expiresAt ? row.expiresAt.getTime() - Date.now() : undefined;
    await this.broker.publish(NOTIFICATION_EXCHANGE, SEND_ROUTING_KEY, envelope, {
      messageId: row.id,
      ...(ttlMs !== undefined ? { expiration: String(Math.max(1, Math.ceil(ttlMs))) } : {}),
    });
  }
}
