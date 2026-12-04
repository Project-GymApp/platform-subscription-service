-- Sign-ups belong to no gym until done: no RLS (plan R-603). Reached only by the
-- public, operator and worker paths. Owner personal data is nulled when a
-- sign-up reaches LAPSED or DONE (research R-613).

CREATE TABLE sign_ups (
    id                     uuid         PRIMARY KEY,
    state                  varchar(10)  NOT NULL CHECK (state IN ('PENDING', 'SETTING_UP', 'DONE', 'FAILED', 'LAPSED')),
    step                   varchar(16)  NOT NULL DEFAULT 'NONE'
        CHECK (step IN ('NONE', 'TENANT_CREATED', 'OWNER_CREATED', 'ACCESS_CREATED', 'SUBSCRIBED', 'DONE')),
    slug                   varchar(40)  NOT NULL,
    slug_key               varchar(40)  NOT NULL,
    gym_name               varchar(120) NOT NULL,
    currency               char(3)      NOT NULL,
    timezone               varchar(64)  NOT NULL,
    owner_first_name       varchar(80),
    owner_last_name        varchar(80),
    owner_email            varchar(254),
    owner_document_type    varchar(10),
    owner_document_number  varchar(40),
    plan_id                uuid         NOT NULL REFERENCES plans (id),
    period                 varchar(7)   NOT NULL CHECK (period IN ('MONTHLY', 'YEARLY')),
    terms_version          varchar(40)  NOT NULL,
    terms_accepted_at      timestamptz  NOT NULL,
    confirmation_hash      char(64)     NOT NULL UNIQUE,
    expires_at             timestamptz  NOT NULL,
    confirmed_at           timestamptz,
    tenant_id              uuid,
    staff_id               uuid,
    failure_reason         varchar(20)  CHECK (failure_reason IN ('SLUG_TAKEN', 'INVALID_SETTINGS', 'REFUSED')),
    next_attempt_at        timestamptz,
    attempts               int          NOT NULL DEFAULT 0,
    source_hash            char(64)     NOT NULL,
    email_hash             char(64)     NOT NULL,
    created_at             timestamptz  NOT NULL DEFAULT now(),
    updated_at             timestamptz  NOT NULL DEFAULT now()
);

-- The slug is held by one live sign-up (FR-002); Organization holds the rest.
CREATE UNIQUE INDEX sign_ups_slug_hold ON sign_ups (slug_key) WHERE state IN ('PENDING', 'SETTING_UP');
CREATE INDEX sign_ups_worker ON sign_ups (state, next_attempt_at);
CREATE INDEX sign_ups_by_source ON sign_ups (source_hash, created_at);
CREATE INDEX sign_ups_by_email ON sign_ups (email_hash, created_at);

GRANT SELECT, INSERT, UPDATE ON sign_ups TO subscription_app;
