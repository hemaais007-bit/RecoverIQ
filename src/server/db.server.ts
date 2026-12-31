import type { Db } from '../db/schema.ts';
import { getDb } from '../db/client.ts';
import { resetDemo } from '../db/seed.ts';

/**
 * Server-side database access for the app.
 *
 * - Production / normal development: DATABASE_URL is required (PostgreSQL/Neon).
 * - Local demo without PostgreSQL: set RECOVERIQ_DEV_PGLITE=1 in development to
 *   use an explicit in-memory PGlite database (seeded on first use). This is an
 *   explicit opt-in and is disabled in production; there is no silent fallback.
 */
const DEV_DB_KEY = '__recoveriqDevPgliteDb__';

type GlobalWithDevDb = typeof globalThis & {
  [DEV_DB_KEY]?: Promise<Db>;
};

export function usingDevPglite(): boolean {
  return (
    !process.env.DATABASE_URL &&
    process.env.NODE_ENV !== 'production' &&
    process.env.RECOVERIQ_DEV_PGLITE === '1'
  );
}

export async function getServerDb(): Promise<Db> {
  if (process.env.DATABASE_URL) return getDb();

  if (process.env.NODE_ENV !== 'production' && process.env.RECOVERIQ_DEV_PGLITE === '1') {
    const g = globalThis as GlobalWithDevDb;
    if (!g[DEV_DB_KEY]) {
      g[DEV_DB_KEY] = (async () => {
        // Dynamic import so the production runtime never loads PGlite unless explicitly enabled.
        const { createTestDb } = await import('../db/test-db.ts');
        const testDb = await createTestDb();
        await resetDemo(testDb.db);
        return testDb.db;
      })();
    }
    return g[DEV_DB_KEY];
  }

  throw new Error(
    'DATABASE_URL is not configured. Set DATABASE_URL to your PostgreSQL/Neon connection string (copy .env.example to .env). For a local in-memory demo only, set RECOVERIQ_DEV_PGLITE=1 in development.',
  );
}
