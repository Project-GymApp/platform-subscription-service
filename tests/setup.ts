// Jest setup. PostgreSQL is started once, in global-setup.ts, and reached
// through TEST_DB_URL. Tests use a fake broker.
jest.setTimeout(120_000);
