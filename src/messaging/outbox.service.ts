import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { outboundTraceparent } from '../observability/correlation';
import type { Announcement } from './interfaces/announcement.interface';
import type { DeliveryPayload } from './interfaces/delivery-payload.interface';
import { Outbox } from './entities/outbox.entity';
import { OutboxCipher } from './outbox-cipher.service';

@Injectable()
export class OutboxService {
  constructor(private readonly cipher: OutboxCipher) {}

  async announce(em: EntityManager, a: Announcement): Promise<string> {
    const eventId = randomUUID();
    const occurredAt = new Date();
    const envelope = {
      eventId,
      eventType: a.eventType,
      eventVersion: 1,
      tenantId: a.tenantId,
      occurredAt: occurredAt.toISOString(),
      actorType: a.actorType,
      actorStaffId: a.actorStaffId,
      traceparent: outboundTraceparent(),
      payload: a.payload,
    };
    await em.insert(Outbox, { id: eventId, tenantId: a.tenantId, kind: 'EVENT', routingKey: a.eventType, payload: envelope, occurredAt });
    return eventId;
  }

  async requestDelivery(em: EntityManager, payload: DeliveryPayload, expiresAt: Date): Promise<string> {
    const id = randomUUID();
    const sealed = this.cipher.seal(JSON.stringify(payload), id);
    await em.insert(Outbox, {
      id,
      tenantId: null,
      kind: 'DELIVERY',
      routingKey: 'message.send',
      payloadEncrypted: sealed.ciphertext,
      iv: sealed.iv,
      authTag: sealed.authTag,
      expiresAt,
      occurredAt: () => 'now()',
    });
    return id;
  }
}
