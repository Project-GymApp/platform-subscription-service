-- The restricted application role. RLS is unbypassable only when the role is
-- not the owner, not a superuser and holds no BYPASSRLS;
-- tests/isolation/roles.spec.ts asserts all three.
--
-- No DELETE is granted on any table, ever (Constitution VII as a grant, 008
-- research R-402): plans are withdrawn, sign-ups lapse or fail, subscriptions
-- are cancelled, history is appended.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'subscription_app') THEN
        EXECUTE format('CREATE ROLE subscription_app LOGIN PASSWORD %L', current_setting('virtue.app_password'));
    ELSE
        EXECUTE format('ALTER ROLE subscription_app LOGIN PASSWORD %L', current_setting('virtue.app_password'));
    END IF;
END
$$;

ALTER ROLE subscription_app NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

DO $$
BEGIN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO subscription_app', current_database());
END
$$;

GRANT USAGE ON SCHEMA public TO subscription_app;
