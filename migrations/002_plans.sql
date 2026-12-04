-- Platform plans: they belong to no gym, so no RLS (001 data-model, FR-040).
-- Reached only by routes that have no gym by nature (operator, public, sign-up).

CREATE TABLE plans (
    id             uuid          PRIMARY KEY,
    name           varchar(80)   NOT NULL,
    name_key       varchar(80)   NOT NULL UNIQUE,
    description    text          NOT NULL DEFAULT '',
    monthly_price  numeric(12,2) NOT NULL CHECK (monthly_price >= 0),
    yearly_price   numeric(12,2) NOT NULL CHECK (yearly_price >= 0),
    currency       char(3)       NOT NULL,
    entitlements   jsonb         NOT NULL DEFAULT '{}',
    status         varchar(10)   NOT NULL DEFAULT 'OFFERED' CHECK (status IN ('OFFERED', 'WITHDRAWN')),
    created_at     timestamptz   NOT NULL DEFAULT now(),
    updated_at     timestamptz   NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON plans TO subscription_app;
