import { Client } from 'pg';
import { migrate } from '../src/database/migrate';
import { TEST_APP_PASSWORD, appUrlFrom } from './support/db';

/**
 * Migrates the compose PostgreSQL once for the run. TEST_DB_URL (owner role) is
 * required: Testcontainers cannot negotiate with Docker Desktop on Windows
 * (002's isolation-pattern note). No RabbitMQ: relay tests use a fake broker.
 */
export default async function globalSetup(): Promise<void> {
  const url = process.env.TEST_DB_URL;
  if (!url) throw new Error('TEST_DB_URL is not set: point it at the owner role of a PostgreSQL (compose.yaml, port 5445)');
  await migrate(url, TEST_APP_PASSWORD);
  // A reused database keeps earlier runs' sign-ups, whose stand-ins are gone: close the open ones.
  const owner = new Client({ connectionString: url });
  await owner.connect();
  await owner.query(`UPDATE sign_ups SET state = 'FAILED', failure_reason = 'REFUSED' WHERE state IN ('PENDING','SETTING_UP')`);
  await owner.end();
  process.env.TEST_APP_DB_URL = appUrlFrom(url);
}
