# Platform Subscription Service (010)

Gyms sign up by themselves; Virtue defines the plans; each gym holds one subscription.
Free for now: prices are shown, nothing is charged. NestJS 11, Node 24, PostgreSQL 17.
Spec: `specs/010-platform-subscription/` in the Virtue SaaS repository.

| Port | Surface | Who |
|------|---------|-----|
| 8089 | `/public/v1` sign-up (no session), `/api/v1/subscription` (staff), `/internal/v1/tenants/{id}/entitlements` (service token, C10) | anyone / staff / services |
| 8189 | `/health/live`, `/health/ready`, `/metrics` | platform |
| 9089 | `/operator/v1` plans, sign-ups, attach / restore | Virtue (`X-Operator-Credential`) |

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
