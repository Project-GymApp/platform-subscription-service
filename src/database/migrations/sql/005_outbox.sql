-- Events and delivery requests. Events carry a gym; a SIGNUP_* delivery request
-- carries none, because the address is unconfirmed and no gym exists (research
-- R-610). payload_encrypted is set to NULL once the broker confirms; the row stays.

CREATE TABLE outbox (
    id                 uuid         PRIMARY KEY,
    tenant_id          uuid,
    kind               varchar(8)   NOT NULL CHECK (kind IN ('EVENT', 'DELIVERY')),
    routing_key        varchar(100) NOT NULL,
    payload            jsonb,
    payload_encrypted  bytea,
    iv                 bytea,
    auth_tag           bytea,
    expires_at         timestamptz,
    occurred_at        timestamptz  NOT NULL,
    published_at       timestamptz,
    attempts           int          NOT NULL DEFAULT 0,
    CONSTRAINT outbox_tenant_required CHECK (kind = 'DELIVERY' OR tenant_id IS NOT NULL)
);

CREATE INDEX outbox_unpublished ON outbox (occurred_at) WHERE published_at IS NULL;

GRANT SELECT, INSERT, UPDATE ON outbox TO subscription_app;
