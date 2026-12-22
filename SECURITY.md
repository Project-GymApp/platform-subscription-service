# Security notes

- **Public surface** (`/public/v1`): no session, rate limited per source and per email (keyed HMAC, no raw address
  stored for limiting). Reveals no person; never confirms or denies an email address; the only gym fact is whether a
  short code is taken. Creates nothing in any other service before the owner confirms the emailed link.
- **Correcting an email**: only the browser that signed up can, with a secret of 32 random bytes kept as its SHA-256. Every answer is
  the same whoever the address belongs to, and the link sent before stops working.
- **Confirmation token**: 32 random bytes, only its SHA-256 is stored. Unknown, expired and lapsed answer identically (`410`).
- **Personal data** (owner name, email, document) is kept only until the sign-up is DONE or LAPSED, then nulled. Nothing is deleted;
  the application role has no `DELETE` on any table.
- **Pre-tenant mail**: `SIGNUP_CONFIRMATION` and `SIGNUP_FAILED` go to Notification with `tenantId: null`. The outbox payload is
  AES-256-GCM encrypted (`DELIVERY_ENCRYPTION_KEY`) and nulled once the broker confirms.
- **Tenant isolation**: `subscriptions` and `subscription_changes` use forced row-level security by `virtue.tenant_id`; a SELECT-only
  policy for `virtue.platform = 'on'` serves workers and operator lists. `subscription_changes` is append-only.
- **One gym per transaction**: every query runs inside `TenantTransaction`, which sets the gym transaction-locally
  before anything else, so a query that forgets its tenant filter still sees one gym. An architecture test forbids
  any other route to the database and lists the only files allowed to run without a gym or across gyms.
- **Peer answers** from Organization, People and Auth are validated against DTOs before use; one that does not read
  is treated as the peer failing or refusing, never as success.
- **Operator port**: an operator's token (Auth's `op+jwt`, audience `virtue-console`, 45 seconds, verified locally) or the
  server's static credential, compared in constant time; a request with both, or with any other token, is refused. Never
  published: only the console's origin forwards to it, removing any `X-Operator-Credential` a browser sends.
- **What operators did** (`operator_actions`) is append-only and never holds the owner's data of a sign-up.
- **Service tokens** (C21): RS256 `private_key_jwt`, audience per callee; inbound C10 requires audience `platform-subscription`
  and scope `subscription:entitlements`.
- **Operator credential**: `OPERATOR_CREDENTIAL` (24+ characters) never appears in a log, response or error; the operator port
  serves nothing to a staff session.
- **Reporting a problem**: security issues go to the project owner privately, not in an issue.
