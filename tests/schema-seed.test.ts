/**
 * Schema, seed and PGlite dialect tests. No AI, no network: an in-memory
 * PGlite database is created through Kysely's built-in PGliteDialect.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { sql, type Transaction } from 'kysely';
import { advanceSimDays, getSimNow, setSimNow } from '../src/db/clock.ts';
import { ALL_TABLES, createSchema, type Database, type OutboxTable, type ProposedActionsTable } from '../src/db/schema.ts';
import { assertSeedMatchesScenarios, buildSeedData, resetDemo } from '../src/db/seed.ts';
import { createTestDb, type TestDb } from '../src/db/test-db.ts';
import { SCENARIO_LIST, SIM_START } from '../src/domain/scenarios.ts';
import { plusDays } from '../src/domain/time.ts';

const EXPECTED_TABLES = [
  'customers',
  'plans',
  'invoices',
  'payments',
  'cases',
  'dossiers',
  'agent_traces',
  'proposed_actions',
  'policy_decisions',
  'approvals',
  'outbox',
  'human_review_tasks',
  'sim_clock',
];

async function expectPgError(promise: Promise<unknown>, code: string, label: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const actual = (error as { code?: string }).code;
    assert.equal(actual, code, `${label}: expected PostgreSQL error ${code}, got ${actual ?? String(error)}`);
    return;
  }
  assert.fail(`${label}: expected PostgreSQL error ${code}, but the query succeeded`);
}

describe('schema and deterministic seed on PGlite', () => {
  let testDb: TestDb;

  before(async () => {
    testDb = await createTestDb();
  });

  after(async () => {
    await testDb.close();
  });

  it('creates every required table exactly once, and createSchema is idempotent', async () => {
    const tables = async () => {
      const result = await sql<{ table_name: string }>`
        select table_name from information_schema.tables where table_schema = 'public'
      `.execute(testDb.db);
      return result.rows.map((row) => row.table_name).sort();
    };

    const first = await tables();
    for (const expected of EXPECTED_TABLES) {
      assert.ok(first.includes(expected), `missing table ${expected}`);
    }

    await createSchema(testDb.db);
    assert.deepEqual(await tables(), first);

    // ALL_TABLES is the reset list and must cover every table we created.
    assert.deepEqual([...ALL_TABLES].sort(), first);
  });

  it('resetDemo seeds the full scenario fixture set', async () => {
    const seed = await resetDemo(testDb.db);
    assertSeedMatchesScenarios(seed);

    const counts: Record<string, number> = {};
    for (const table of ALL_TABLES) {
      const result = await sql<{ count: number }>`select count(*)::int as count from ${sql.table(table)}`.execute(testDb.db);
      counts[table] = result.rows[0]?.count ?? -1;
    }

    assert.equal(counts.plans, 4);
    assert.equal(counts.customers, 7);
    assert.equal(counts.invoices, 10);
    assert.equal(counts.payments, 11);
    assert.equal(counts.cases, 2);
    assert.equal(counts.dossiers, 2);
    assert.equal(counts.agent_traces, 2);
    assert.equal(counts.proposed_actions, 2);
    assert.equal(counts.outbox, 1);
    assert.equal(counts.approvals, 0);
    assert.equal(counts.policy_decisions, 0);
    assert.equal(counts.human_review_tasks, 0);
    assert.equal(counts.sim_clock, 1);

    assert.equal(SCENARIO_LIST.length, 6);
    for (const scenario of SCENARIO_LIST) {
      const invoice = seed.invoices.find((row) => row.id === scenario.invoiceId);
      assert.ok(invoice, `scenario ${scenario.key} invoice exists`);
      assert.equal(invoice.status, 'open');
      assert.equal(invoice.customer_id, scenario.customerId);
      const failed = seed.payments.filter((row) => row.invoice_id === scenario.invoiceId && row.status === 'failed');
      assert.ok(failed.length >= 1, `scenario ${scenario.key} has a failed payment`);
    }
  });

  it('scenario fixtures carry the failure codes the scenarios depend on', async () => {
    const payments = await testDb.db.selectFrom('payments').selectAll().execute();
    const codeFor = (invoiceId: string) =>
      payments.filter((row) => row.invoice_id === invoiceId && row.status === 'failed').map((row) => row.failure_code);

    assert.deepEqual(codeFor('inv_s1_1001'), ['insufficient_funds']);
    assert.deepEqual(codeFor('inv_s2_2001'), ['stolen_card']);
    assert.deepEqual(codeFor('inv_s3_3001'), ['insufficient_funds']);
    assert.deepEqual(codeFor('inv_s4_4001'), ['card_declined']);
    assert.deepEqual(codeFor('inv_s5_5001'), ['processing_error']);
    assert.deepEqual(codeFor('inv_x_6001'), ['insufficient_funds']);

    // Scenario 4 history: a committed discount for Rohan in the last 12 months.
    const priorDiscount = await testDb.db
      .selectFrom('proposed_actions')
      .selectAll()
      .where('customer_id', '=', 'cus_rohan_verma')
      .where('type', '=', 'offer_discount')
      .where('status', '=', 'committed')
      .executeTakeFirstOrThrow();
    assert.deepEqual(priorDiscount.terms, { type: 'offer_discount', percent: 10 });
    assert.equal(priorDiscount.invoice_id, 'inv_s4_4000');
    assert.ok(priorDiscount.created_at < SIM_START);
  });

  it('round-trips JSONB terms, evidence ids and payloads as structured data', async () => {
    const action = await testDb.db
      .selectFrom('proposed_actions')
      .selectAll()
      .where('id', '=', 'act_seed_s4_discount')
      .executeTakeFirstOrThrow();
    assert.deepEqual(action.terms, { type: 'offer_discount', percent: 10 });
    assert.deepEqual(action.evidence_ids, ['E1', 'E2']);
    assert.equal(action.idempotency_key, 'idem:act_seed_s4_discount');

    const outbox = await testDb.db.selectFrom('outbox').selectAll().executeTakeFirstOrThrow();
    assert.equal(outbox.status, 'dispatched');
    assert.equal(outbox.attempts, 1);
    assert.equal(outbox.idempotency_key, action.idempotency_key);
    assert.deepEqual(outbox.payload.terms, { type: 'offer_discount', percent: 10 });
    assert.equal(outbox.payload.invoiceId, 'inv_s4_4000');

    const dossier = await testDb.db.selectFrom('dossiers').selectAll().where('case_id', '=', 'case_seed_s4_hist').executeTakeFirstOrThrow();
    assert.equal(dossier.facts.length, 2);
    assert.equal(dossier.facts[0]?.id, 'E1');
    assert.deepEqual(dossier.facts[1]?.value, { invoiceId: 'inv_s4_4000', amountPaise: 149_900, failureCode: 'card_declined' });
  });

  it('stores every seeded timestamp as a canonical ISO-8601 UTC string derived from SIM_START', async () => {
    const seed = buildSeedData();
    const timestamps = [
      ...seed.plans.map((row) => row.created_at),
      ...seed.customers.map((row) => row.created_at),
      ...seed.invoices.flatMap((row) => [row.created_at, row.due_at, ...(row.paid_at ? [row.paid_at] : [])]),
      ...seed.payments.flatMap((row) => [row.attempted_at, row.created_at]),
      ...seed.cases.flatMap((row) => [row.created_at, row.updated_at, ...(row.closed_at ? [row.closed_at] : [])]),
      ...seed.proposed_actions.flatMap((row) => [row.created_at, row.updated_at]),
      ...seed.dossiers.map((row) => row.created_at),
      ...seed.agent_traces.map((row) => row.created_at),
      ...seed.outbox.flatMap((row) => [row.created_at, row.updated_at, ...(row.dispatched_at ? [row.dispatched_at] : [])]),
      SIM_START,
    ];
    for (const timestamp of timestamps) {
      assert.match(timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, `not canonical ISO: ${timestamp}`);
      assert.ok(timestamp <= SIM_START, `seed timestamp ${timestamp} is after the simulated now`);
    }
  });

  it('resetDemo is idempotent and restores mutated rows', async () => {
    await testDb.db.updateTable('customers').set({ name: 'Tampered Name' }).where('id', '=', 'cus_arjun_mehta').execute();
    await testDb.db
      .insertInto('plans')
      .values({ id: 'plan_tampered', name: 'Tampered', price_paise: 100, interval: 'month', created_at: SIM_START })
      .execute();

    await resetDemo(testDb.db);

    const customer = await testDb.db.selectFrom('customers').selectAll().where('id', '=', 'cus_arjun_mehta').executeTakeFirstOrThrow();
    assert.equal(customer.name, 'Arjun Mehta');
    const tampered = await testDb.db.selectFrom('plans').selectAll().where('id', '=', 'plan_tampered').executeTakeFirst();
    assert.equal(tampered, undefined);
    const actions = await testDb.db.selectFrom('proposed_actions').selectAll().execute();
    assert.equal(actions.length, 2);
  });

  it('enforces uniqueness of idempotency keys in proposed_actions and the outbox, and one outbox row per action', async () => {
    const seed = buildSeedData();
    const templateAction = seed.proposed_actions[0]!;
    const templateOutbox = seed.outbox[0]!;

    // Duplicate proposed action idempotency key.
    const duplicateAction: ProposedActionsTable = {
      ...templateAction,
      id: 'act_duplicate_key',
      idempotency_key: templateAction.idempotency_key,
      case_id: 'case_seed_x_unrecovered',
      customer_id: 'cus_dev_malhotra',
      invoice_id: 'inv_x_7001',
    };
    await expectPgError(
      testDb.db.insertInto('proposed_actions').values(duplicateAction).execute(),
      '23505',
      'duplicate proposed_actions.idempotency_key',
    );

    // Duplicate outbox idempotency key for a fresh action + fresh outbox id.
    const newAction: ProposedActionsTable = {
      ...templateAction,
      id: 'act_outbox_probe',
      idempotency_key: 'idem:act_outbox_probe',
      case_id: 'case_seed_x_unrecovered',
      customer_id: 'cus_dev_malhotra',
      invoice_id: 'inv_x_7001',
    };
    await testDb.db.insertInto('proposed_actions').values(newAction).execute();

    const duplicateKeyOutbox: OutboxTable = {
      ...templateOutbox,
      id: 'out_duplicate_key',
      action_id: 'act_outbox_probe',
      idempotency_key: templateOutbox.idempotency_key,
      case_id: 'case_seed_x_unrecovered',
    };
    await expectPgError(
      testDb.db.insertInto('outbox').values(duplicateKeyOutbox).execute(),
      '23505',
      'duplicate outbox.idempotency_key',
    );

    // Second outbox row for the same action id (different key) is also rejected.
    const duplicateActionOutbox: OutboxTable = {
      ...templateOutbox,
      id: 'out_duplicate_action',
      action_id: templateOutbox.action_id,
      idempotency_key: 'idem:another-key',
    };
    await expectPgError(
      testDb.db.insertInto('outbox').values(duplicateActionOutbox).execute(),
      '23505',
      'duplicate outbox.action_id',
    );

    await resetDemo(testDb.db);
  });

  it('enforces foreign keys and CHECK constraints', async () => {
    const seed = buildSeedData();
    const payment = { ...seed.payments[0]!, id: 'pay_orphan', invoice_id: 'inv_does_not_exist' };
    await expectPgError(testDb.db.insertInto('payments').values(payment).execute(), '23503', 'orphan payment');

    const freePlan = { id: 'plan_free', name: 'Free', price_paise: 0, interval: 'month', created_at: SIM_START };
    await expectPgError(testDb.db.insertInto('plans').values(freePlan).execute(), '23514', 'zero-price plan');

    const badAction = {
      ...seed.proposed_actions[0]!,
      id: 'act_bad_type',
      idempotency_key: 'idem:act_bad_type',
      type: 'wire_transfer',
    };
    await expectPgError(
      testDb.db.insertInto('proposed_actions').values(badAction as unknown as ProposedActionsTable).execute(),
      '23514',
      'unknown action type',
    );
  });

  it('rolls back a failed transaction atomically (foundation for safe commit)', async () => {
    const before = await testDb.db.selectFrom('plans').selectAll().execute();
    await assert.rejects(
      testDb.db.transaction().execute(async (trx: Transaction<Database>) => {
        await trx
          .insertInto('plans')
          .values({ id: 'plan_rollback', name: 'Rollback', price_paise: 1000, interval: 'month', created_at: SIM_START })
          .execute();
        throw new Error('simulated failure after insert');
      }),
      /simulated failure/,
    );
    const after = await testDb.db.selectFrom('plans').selectAll().execute();
    assert.deepEqual(
      after.map((row) => row.id).sort(),
      before.map((row) => row.id).sort(),
    );
    const leaked = await testDb.db.selectFrom('plans').selectAll().where('id', '=', 'plan_rollback').executeTakeFirst();
    assert.equal(leaked, undefined);
  });

  it('uses the injected sim_clock for time and resets it with the demo', async () => {
    assert.equal(await getSimNow(testDb.db), SIM_START);

    const advanced = await advanceSimDays(testDb.db, 3);
    assert.equal(advanced, plusDays(SIM_START, 3));
    assert.equal(await getSimNow(testDb.db), plusDays(SIM_START, 3));

    await setSimNow(testDb.db, plusDays(SIM_START, 10));
    assert.equal(await getSimNow(testDb.db), plusDays(SIM_START, 10));

    await assert.rejects(advanceSimDays(testDb.db, 0), /positive whole number/);
    await assert.rejects(advanceSimDays(testDb.db, 1.5), /positive whole number/);

    await resetDemo(testDb.db);
    assert.equal(await getSimNow(testDb.db), SIM_START);
  });
});
