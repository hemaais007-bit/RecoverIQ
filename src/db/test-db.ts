/**
 * In-memory PostgreSQL (PGlite) for tests, wired through Kysely's built-in
 * `PGliteDialect`. Each call returns an isolated database with the schema
 * already created. No network, no PostgreSQL server.
 */

import { PGlite } from '@electric-sql/pglite';
import { Kysely, PGliteDialect } from 'kysely';
import { createSchema, type Database, type Db } from './schema.ts';
import { JsonbSerializationPlugin } from './jsonb-plugin.ts';

export interface TestDb {
  db: Db;
  /** Underlying PGlite instance, for raw queries or assertions. */
  pglite: PGlite;
  close: () => Promise<void>;
}

export async function createTestDb(): Promise<TestDb> {
  const pglite = new PGlite();
  await pglite.waitReady;
  const db = new Kysely<Database>({ dialect: new PGliteDialect({ pglite }), plugins: [new JsonbSerializationPlugin()] });
  await createSchema(db);
  return {
    db,
    pglite,
    close: async () => {
      await db.destroy();
    },
  };
}
