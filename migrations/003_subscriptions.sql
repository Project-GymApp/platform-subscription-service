-- One subscription per gym, and its history. Tenant tables: row-level security
-- enabled and forced in this same file (Constitution II). One SELECT-only
-- policy admits `virtue.platform = 'on'` for the two workers that must find work
-- across gyms (plan R-603); every write still goes through a gym's own context.

CREATE TABLE subscriptions (
    id                  uuid         PRIMARY KEY,
    tenant_id           uuid         NOT NULL UNIQUE,
    plan_id             uuid         NOT NULL REFERENCES plans (id),
    period              varchar(7)   NOT NULL CHECK (period IN ('MONTHLY', 'YEARLY')),
    state               varchar(9)   NOT NULL CHECK (state IN ('ACTIVE', 'CANCELLED')),
    started_at          timestamptz  NOT NULL,
    terms_version       varchar(40),
    terms_accepted_at   timestamptz,
    gym_suspension      varchar(7)   NOT NULL DEFAULT 'LIFTED' CHECK (gym_suspension IN ('APPLIED', 'LIFTED')),
    created_at          timestamptz  NOT NULL DEFAULT now(),
    updated_at          timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX subscriptions_unsynced ON subscriptions (updated_at)
    WHERE (state = 'CANCELLED') <> (gym_suspension = 'APPLIED');

CREATE TABLE subscription_changes (
    id               uuid          PRIMARY KEY,
    tenant_id        uuid          NOT NULL,
    subscription_id  uuid          NOT NULL REFERENCES subscriptions (id),
    kind             varchar(10)   NOT NULL CHECK (kind IN ('ACTIVATED', 'CHANGED', 'CANCELLED', 'RESTORED')),
    from_plan_id     uuid,
    to_plan_id       uuid,
    from_period      varchar(7),
    to_period        varchar(7),
    price_shown      numeric(12,2),
    currency         char(3),
    actor_type       varchar(8)    NOT NULL CHECK (actor_type IN ('STAFF', 'OPERATOR', 'SIGNUP')),
    actor_staff_id   uuid,
    occurred_at      timestamptz   NOT NULL
);

CREATE INDEX subscription_changes_by_subscription ON subscription_changes (subscription_id, occurred_at);

ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE subscription_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_changes FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON subscriptions
    USING (tenant_id = nullif(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('virtue.tenant_id', true), '')::uuid);
CREATE POLICY platform_read ON subscriptions FOR SELECT
    USING (current_setting('virtue.platform', true) = 'on');

CREATE POLICY tenant_isolation ON subscription_changes
    USING (tenant_id = nullif(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('virtue.tenant_id', true), '')::uuid);
CREATE POLICY platform_read ON subscription_changes FOR SELECT
    USING (current_setting('virtue.platform', true) = 'on');

GRANT SELECT, INSERT, UPDATE ON subscriptions TO subscription_app;
-- History is append-only: no UPDATE, no DELETE.
GRANT SELECT, INSERT ON subscription_changes TO subscription_app;
