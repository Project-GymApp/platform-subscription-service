# Platform Subscription Service (010)

Gyms sign up by themselves; Virtue defines the plans; each gym holds one subscription.
Free for now: prices are shown, nothing is charged. NestJS 11, Node 24, PostgreSQL 17.
Spec: `specs/010-platform-subscription/` in the Virtue SaaS repository.

| Port | Surface | Who |
|------|---------|-----|
| 8089 | `/public/v1` sign-up (no session), `/api/v1/subscription` (staff), `/internal/v1/tenants/{id}/entitlements` (service token, C10) | anyone / staff / services |
| 8189 | `/health/live`, `/health/ready`, `/metrics` | platform |
| 9089 | `/operator/v1` plans, sign-ups, gyms' subscriptions | Virtue: an operator's token from the console (015), or the server's `X-Operator-Credential`, never both |

## Architecture

NestJS 11 on Node 24 · PostgreSQL through TypeORM 1.1 (own `DataSource`, no `@nestjs/typeorm`) · RabbitMQ
through `amqplib` · peers through `@nestjs/axios` · `jose` · `@nestjs/config`, `class-validator`, `@nestjs/terminus`, `prom-client`.

```text
src/
  plans/          Virtue's plan catalog (operator port)
  signups/        public sign-up, the sign-up worker and sweeper, operator view and resume
  operators/      what operators did to plans and sign-ups (015)
  subscriptions/  staff, operator and entitlements (C10) routes; the reconciler telling Organization
  clients/        Organization, People and Auth over one PeerCaller; C21 tokens; answers validated (dto/)
  rate-limit/     public-surface limits
  messaging/      outbox writer, its cipher, relay, broker
  common/         guards, decorators, filters, pipes, validators, parseAs, interfaces
  database/       DataSource, TenantTransaction, naming strategy, migrations (sql/ carries the SQL)
  security/  health/  observability/  config/
```

Plans and subscriptions carry a version: an operator's change needs `If-Match` (`428` without it, `412` with an
old one). `operator_actions` and `subscription_changes` name who made each one. A sign-up that has not
advanced for `STUCK_AFTER_MINUTES`, or that failed within the last 30 days, counts in `GET signups/summary`.

`TRUSTED_PROXIES` names the proxies whose `X-Forwarded-For` is believed: the public limits count by it.

Each feature folder follows the template of Virtue SaaS `specs/011-nestjs-refactor/contracts/service-template.md`:
one building block per file, DTOs in `dto/`, entities in `entities/`, exported types in `interfaces/`.
`tests/architecture/structure.spec.ts` holds it.

### Persistence

Every unit of work runs through `TenantTransaction`. `run(tenantId, em => ...)` opens a transaction whose
first statement fixes the gym (`set_config('virtue.tenant_id', ..., true)`), so row-level security sees
exactly one gym. `system(em => ...)` fixes none and serves the tables that belong to no gym (`plans`,
`sign_ups`, `outbox`). `platform(em => ...)` also sets `virtue.platform = 'on'`, which admits read-only
access across gyms, and is used only by readiness, the reconciler's sweep and the operator's sign-up list.
Repositories and query builders come only from that `em`; nothing injects a repository or touches
`DataSource` outside `src/database/` (`tests/architecture/db-access.spec.ts`). Writes are explicit
`insert`/`update`, never `save()`. Rows are claimed with `FOR UPDATE SKIP LOCKED` (worker, relay).
Hand-written SQL remains in one place: the sign-up rate limit's two counts over one hour.

The data source starts in the background: the service answers `/health/live` with its database down and
turns ready when it comes up, retrying from 1 s to 30 s.

`pnpm migrate` runs the TypeORM migrations in `src/database/migrations/` as the owner, each carrying its
SQL file from `sql/` unchanged; history is TypeORM's `migrations` table.

## Reasons the code does not show

The code carries no comments (constitution, Principle X). What a change here could break without noticing:

- **`If-Match` is required on changes.** A read returns the row's version as an `ETag`; a change without it is `428`, so nobody overwrites a change they have not seen.
- **Service tokens fail closed.** One token is cached per audience and renewed a minute early; concurrent callers share one request. With Auth down the cached token is used until it expires, then outbound calls answer `503`.
- **Logs keep an allowlist of fields.** Anything not on the list is dropped, and the logger is given identifiers, never an event. A failed health check or a wrong setting is reported without its value: a driver error can name hosts and roles.
- **No outbound call happens inside a transaction.** Each sign-up step is recorded after its call returns and is idempotent at its owner, so an interruption resumes without creating anything twice.
- **Cancelling does not suspend the gym directly.** It records the intent and the reconciler tells Organization, so a failed commit cannot leave a suspended gym with an active subscription.
- **Unique constraints settle the races:** one subscription per gym, and one holder per short code.
- **The operator port takes a console token or the server's credential, never both.** The token lasts 45 seconds, so a deactivated operator is out within the minute. Lengths are compared first because `timingSafeEqual` throws on unequal ones.
- **A confirmation email is sealed in the database** and erased once the broker confirms it.
- **Known limit:** the public reads are limited in memory per instance; a second instance doubles the ceiling.

## Develop

```powershell
docker compose up -d                    # PostgreSQL on 5445
cp .env.example .env
pnpm install
pnpm migrate
pnpm start:dev
```

## Test

```powershell
$env:TEST_DB_URL = 'postgres://subscription_owner:owner_password@localhost:5445/subscription'
pnpm test          # no broker needed: the relay runs against a fake one
pnpm lint; pnpm typecheck
```

Sign-up is a table-backed state machine (`PENDING -> SETTING_UP -> DONE | FAILED | LAPSED`), five
resumable steps, one peer call per step, never inside a transaction. See `SECURITY.md` for what is stored.

Operations (stuck sign-ups, the outbox, the reconciler, key rotation): `docs/operations.md`.
