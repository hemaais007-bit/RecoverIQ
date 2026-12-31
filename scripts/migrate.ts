/**
 * Create the schema against DATABASE_URL. Safe to run repeatedly.
 * Usage: npm run db:migrate
 */

import { closeDb, getDb } from '../src/db/client.ts';
import { createSchema } from '../src/db/schema.ts';

async function main(): Promise<void> {
  const db = getDb();
  try {
    await createSchema(db);
    console.log('Schema is up to date.');
  } finally {
    await closeDb();
  }
}

await main();
