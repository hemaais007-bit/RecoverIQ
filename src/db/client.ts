/**
 * Runtime database client (PostgreSQL / Neon) through Kysely.
 *
 * Tests use PGlite through Kysely's built-in `PGliteDialect` (see
 * `test-db.ts`) so no PostgreSQL server or network access is needed there.
 */

import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { Database, Db } from './schema.ts';
import { JsonbSerializationPlugin } from './jsonb-plugin.ts';

export function createPostgresDb(connectionString: string): Db {
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to connect to PostgreSQL');
  }
  const pool = new Pool({ connectionString, max: 5 });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }), plugins: [new JsonbSerializationPlugin()] });
}

let cached: Db | null = null;

/**
 * Process-wide database handle for server code and scripts. Throws a clear
 * error when DATABASE_URL is missing; there is no silent fallback.
 */
export function getDb(): Db {
  if (cached) return cached;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Copy .env.example to .env and add your PostgreSQL connection string.');
  }
  cached = createPostgresDb(connectionString);
  return cached;
}

/** Close the cached handle (used by scripts and tests). */
export async function closeDb(): Promise<void> {
  if (!cached) return;
  const db = cached;
  cached = null;
  await db.destroy();
}
