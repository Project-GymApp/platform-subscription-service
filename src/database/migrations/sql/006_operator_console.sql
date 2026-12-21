-- 015: the operator console, and correcting a sign-up's email.

-- Optimistic concurrency (If-Match). A subscription's version does not move with
-- gym_suspension: the reconciler's own bookkeeping is no change an operator made.
ALTER TABLE plans ADD COLUMN version int NOT NULL DEFAULT 1;
ALTER TABLE subscriptions ADD COLUMN version int NOT NULL DEFAULT 1;

-- Which operator (Auth's id, no foreign key). Null: from the server, with the shared credential.
ALTER TABLE subscription_changes ADD COLUMN actor_operator_id uuid;
ALTER TABLE subscription_changes ADD CONSTRAINT subscription_changes_operator
    CHECK (actor_operator_id IS NULL OR actor_type = 'OPERATOR');

ALTER TABLE sign_ups ADD COLUMN correction_hash char(64) UNIQUE;
ALTER TABLE sign_ups ADD COLUMN privacy_version varchar(40);

-- One row for each confirmation requested, by signing up or correcting: what the hourly limits count.
CREATE TABLE sign_up_messages (
    id           uuid         PRIMARY KEY,
    sign_up_id   uuid         NOT NULL REFERENCES sign_ups (id),
    source_hash  char(64)     NOT NULL,
    email_hash   char(64)     NOT NULL,
    created_at   timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX sign_up_messages_by_source ON sign_up_messages (source_hash, created_at);
CREATE INDEX sign_up_messages_by_email ON sign_up_messages (email_hash, created_at);

-- A deployment does not reset the limits.
INSERT INTO sign_up_messages (id, sign_up_id, source_hash, email_hash, created_at)
SELECT gen_random_uuid(), id, source_hash, email_hash, created_at FROM sign_ups
 WHERE created_at > now() - interval '1 hour';

DROP INDEX sign_ups_by_source;
DROP INDEX sign_ups_by_email;

-- What Virtue's operators do to plans and sign-ups. It names no owner and belongs to no gym:
-- what they do to a gym's subscription is in subscription_changes, under that gym.
CREATE TABLE operator_actions (
    id            uuid         PRIMARY KEY,
    subject_type  varchar(8)   NOT NULL CHECK (subject_type IN ('PLAN', 'SIGN_UP')),
    subject_id    uuid         NOT NULL,
    kind          varchar(10)  NOT NULL CHECK (kind IN ('CREATED', 'EDITED', 'WITHDRAWN', 'OFFERED', 'RESUMED')),
    detail        jsonb        NOT NULL DEFAULT '{}',
    operator_id   uuid,
    occurred_at   timestamptz  NOT NULL
);

CREATE INDEX operator_actions_by_subject ON operator_actions (subject_id, occurred_at);

-- Both are append-only: no UPDATE, no DELETE.
GRANT SELECT, INSERT ON sign_up_messages, operator_actions TO subscription_app;
