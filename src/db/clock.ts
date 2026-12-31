/**
 * Simulated clock stored in the single-row `sim_clock` table.
 *
 * Every policy decision, retry gap, dispatcher check and "Advance 3 days"
 * action takes its "now" from here. Nothing reads the real clock for policy
 * data, and the database `now()` function is never used.
 */

import { sql } from 'kysely';
import { DAY_MS, parseIso, toIso } from '../domain/time.ts';
import type { Db } from './schema.ts';

export async function getSimNow(db: Db): Promise<string> {
  const row = await db.selectFrom('sim_clock').select(['now']).where('id', '=', 'singleton').executeTakeFirst();
  if (!row) {
    throw new Error('sim_clock row is missing; run the seed (npm run db:seed) first');
  }
  return row.now;
}

export async function setSimNow(db: Db, nowIso: string): Promise<string> {
  const canonical = toIso(parseIso(nowIso));
  await db
    .insertInto('sim_clock')
    .values({ id: 'singleton', now: canonical, updated_at: canonical })
    .onConflict((oc) => oc.column('id').doUpdateSet({ now: canonical, updated_at: canonical }))
    .execute();
  return canonical;
}

/** Move the simulated clock forward by `days` days and return the new now. */
export async function advanceSimDays(db: Db, days: number): Promise<string> {
  if (!Number.isInteger(days) || days <= 0) {
    throw new Error('Days to advance must be a positive whole number');
  }
  const current = await getSimNow(db);
  const next = toIso(parseIso(current) + days * DAY_MS);
  await db.updateTable('sim_clock').set({ now: next, updated_at: next }).where('id', '=', 'singleton').execute();
  return next;
}

/** Ensure the singleton row exists (used by schema bootstrap). */
export async function ensureSimClock(db: Db, initialNow: string): Promise<void> {
  await sql`INSERT INTO sim_clock (id, now, updated_at) VALUES ('singleton', ${initialNow}, ${initialNow}) ON CONFLICT (id) DO NOTHING`.execute(db);
}
