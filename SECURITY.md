# Security notes

- **Public surface** (`/public/v1`): no session, rate limited per source and per email (keyed HMAC, no raw address
  stored for limiting). Reveals no person; never confirms or denies an email address; the only gym fact is whether a
  short code is taken. Creates nothing in any other service before the owner confirms the emailed link.
- **Confirmation token**: 32 random bytes, only its SHA-256 is stored. Unknown, expired and lapsed answer identically (`410`).
- **Personal data** (owner name, email, document) is kept only until the sign-up is DONE or LAPSED, then nulled. Nothing is deleted;
  the application role has no `DELETE` on any table.
- **Pre-tenant mail**: `SIGNUP_CONFIRMATION` and `SIGNUP_FAILED` go to Notification with `tenantId: null`. The outbox payload is
  AES-256-GCM encrypted (`DELIVERY_ENCRYPTION_KEY`) and nulled once the broker confirms.
- **Tenant isolation**: `subscriptions` and `subscription_changes` use forced row-level security by `virtue.tenant_id`; a SELECT-only
  policy for `virtue.platform = 'on'` serves workers and operator lists. `subscription_changes` is append-only.
- **Operator port**: one static credential, constant-time compare; any request carrying `Authorization` is refused.
- **Service tokens** (C21): RS256 `private_key_jwt`, audience per callee; inbound C10 requires audience `platform-subscription`
  and scope `subscription:entitlements`.
- **Operator credential**: `OPERATOR_CREDENTIAL` (24+ characters) never appears in a log, response or error; the operator port
  serves nothing to a staff session.
- **Reporting a problem**: security issues go to the project owner privately, not in an issue.
