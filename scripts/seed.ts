/**
 * Create the schema if needed, then reset the demo to its deterministic seed.
 * Usage: npm run db:seed
 */

import { closeDb, getDb } from '../src/db/client.ts';
import { createSchema } from '../src/db/schema.ts';
import { loadLocalEnv } from './load-env.ts';

loadLocalEnv();
import { assertSeedMatchesScenarios, resetDemo } from '../src/db/seed.ts';
import { SIM_START } from '../src/domain/scenarios.ts';

async function main(): Promise<void> {
  const db = getDb();
  try {
    await createSchema(db);
    const seed = await resetDemo(db);
    assertSeedMatchesScenarios(seed);
    console.log(
      `Demo reset: ${seed.customers.length} customers, ${seed.invoices.length} invoices, ${seed.cases.length} seeded cases. Simulated now = ${SIM_START}`,
    );
  } finally {
    await closeDb();
  }
}

await main();
