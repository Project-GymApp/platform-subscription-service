import { randomUUID } from 'node:crypto';
import type { Tx } from '../database/db';
import { outboundTraceparent } from '../observability/correlation';
import type { Announcement } from './interfaces/announcement.interface';
import type { DeliveryPayload } from './interfaces/delivery-payload.interface';
import type { OutboxCipher } from './outbox-cipher.service';

/**
 * Writes into `outbox` inside the caller's transaction, so a message exists
 * exactly when the change does (001 FR-039, research R-616). The row holds
 * 001's whole envelope; absent values are JSON null, never "".
 */
export async function announce(tx: Tx, a: Announcement): Promise<string> {
  const eventId = randomUUID();
  const occurredAt = new Date();
  const envelope = {
    eventId,
    eventType: a.eventType,
    eventVersion: 1,
    tenantId: a.tenantId,
    occurredAt: occurredAt.toISOString(),
    actorType: a.actorStaffId ? 'STAFF' : 'SYSTEM',
    actorStaffId: a.actorStaffId,
    traceparent: outboundTraceparent(),
    payload: a.payload,
  };
  await tx.query(
    `INSERT INTO outbox (id, tenant_id, kind, routing_key, payload, occurred_at)
     VALUES ($1, $2, 'EVENT', $3, $4, $5)`,
    [eventId, a.tenantId, a.eventType, JSON.stringify(envelope), occurredAt],
  );
  return eventId;
}

/**
 * A delivery request for Notification, sealed at rest: address and capability
 * exist in the database only as ciphertext, and not even that once the broker
 * has confirmed the message (the relay nulls it). `tenantId` is null - the
 * address is unconfirmed, so no gym exists.
 */
export async function requestDelivery(tx: Tx, cipher: OutboxCipher, payload: DeliveryPayload, expiresAt: Date): Promise<string> {
  const id = randomUUID();
  const sealed = cipher.seal(JSON.stringify(payload), id);
  await tx.query(
    `INSERT INTO outbox (id, tenant_id, kind, routing_key, payload_encrypted, iv, auth_tag, expires_at, occurred_at)
     VALUES ($1, NULL, 'DELIVERY', 'message.send', $2, $3, $4, $5, now())`,
    [id, sealed.ciphertext, sealed.iv, sealed.authTag, expiresAt],
  );
  return id;
}
