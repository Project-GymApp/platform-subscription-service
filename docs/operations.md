# Operations

## Sign-ups that do not finish

A sign-up in `SETTING_UP` is worked one step per pass (`WORKER_POLL_MS`), one peer call per step, never inside
a transaction. A transient failure (peer down, timeout, `5xx`) backs off and keeps the step; a refusal fails the
sign-up for good (`SLUG_TAKEN`, `INVALID_SETTINGS`, `REFUSED`) and mails the owner. Nothing is ever deleted.

```
GET  :9089/operator/v1/signups?stuck=true      SETTING_UP and not advanced for STUCK_AFTER_MINUTES (15)
GET  :9089/operator/v1/signups/{id}            step, attempts, failureReason, tenantId, staffId
POST :9089/operator/v1/signups/{id}/resume     FAILED or stuck -> SETTING_UP, tries now
```

Stuck is almost always a peer that is down: the log line names the step (`create-gym`, `create-owner`,
`create-access`, `subscribe`, `complete-gym`) and the peer, never a value. `401`/`403` from a peer means the
service token or its grants are wrong, not that the sign-up is refused: it waits until fixed.

## Pending sign-ups lapse

A `PENDING` sign-up lapses after `SIGNUP_TTL_HOURS` (24): owner fields are nulled and the short code is free
again. The sweeper runs with the worker; a lapsed sign-up's token answers `410`, like an unknown one.

## The outbox

Events and delivery requests are written in the same transaction as the change and relayed afterwards on a
confirm channel, in order, marked published only on confirmation. With the broker down, sign-ups and changes
continue and messages wait:

```sql
SELECT kind, count(*), min(occurred_at) FROM outbox WHERE published_at IS NULL GROUP BY kind;
```

`DELIVERY` rows hold the owner's address and the token encrypted (`DELIVERY_ENCRYPTION_KEY`) until the broker
confirms, then `payload_encrypted` is nulled. A confirmation email whose sign-up has expired is not sent late:
its broker `expiration` is the time left.

## The reconciler

A cancellation records itself, then suspends the gym in Organization (C29, cause `SUBSCRIPTION`). If
Organization is down the answer is `suspension: pending` and the reconciler applies it on the next pass
(`RECONCILE_INTERVAL_MS`), also lifting a suspension after a restore. It touches only its own cause.

## The service key

This service signs its C21 assertions with `PLATFORM_SUBSCRIPTION_KEY_FILE` (kid
`PLATFORM_SUBSCRIPTION_KEY_ID`); Auth holds the public half as `platform-subscription.<kid>.pem`. To rotate: add
the new public key to Auth, switch the file and kid here, remove the old one from Auth. With Auth down a cached
token is used until it expires (5 minutes); then sign-ups wait and operator attach answers `503`.

## Dependencies

| Down | Effect |
|---|---|
| Organization | Availability `503` (never "available"); sign-ups wait at their step; cancel answers `pending` |
| People or Auth | Sign-ups wait at their step; nothing else |
| Auth tokens | As above once cached tokens expire; incoming requests still verify against cached JWKS |
| Broker | Nothing visible; messages and events wait in the outbox |
| Own database | Everything answers `500`; readiness `503` |

## Rate limits

Sign-up submissions: `SIGNUPS_PER_SOURCE_HOUR` (10) and `SIGNUPS_PER_EMAIL_HOUR` (3), counted from the `sign_ups`
rows of the last hour by keyed hash (`RATE_LIMIT_KEY`), so they hold across instances and restarts and no raw
address or source is stored. The two public reads and confirm have a per-source ceiling of 300 an hour, kept in
memory per instance. `429` carries `Retry-After`. Changing `RATE_LIMIT_KEY` resets the keyed windows.
