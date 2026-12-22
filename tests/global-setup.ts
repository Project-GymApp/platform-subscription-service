import { Client } from 'pg';
import { migrate } from '../src/database/migrate';
import { TEST_APP_PASSWORD, appUrlFrom } from './support/db';

export default async function globalSetup(): Promise<void> {
  const url = process.env.TEST_DB_URL;
  if (!url) throw new Error('TEST_DB_URL is not set: point it at the owner role of a PostgreSQL (compose.yaml, port 5445)');
  await migrate(url, TEST_APP_PASSWORD);
  const owner = new Client({ connectionString: url });
  await owner.connect();
  await owner.query(`UPDATE sign_ups SET state = 'FAILED', failure_reason = 'REFUSED' WHERE state IN ('PENDING','SETTING_UP')`);
  await owner.end();
  process.env.TEST_APP_DB_URL = appUrlFrom(url);
}
