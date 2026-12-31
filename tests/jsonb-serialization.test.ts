import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createTestDb, type TestDb } from '../src/db/test-db.ts';
import { resetDemo } from '../src/db/seed.ts';
import type { Db } from '../src/db/schema.ts';

describe('JSONB serialization of arrays and nested objects', () => {
  let testDb: TestDb;

  before(async () => {
    testDb = await createTestDb();
    await resetDemo(testDb.db);
  });

  after(async () => {
    await testDb.close();
  });

  it('round-trips JSONB arrays and nested objects on insert', async () => {
    const db: Db = testDb.db;

    const nested = {
      tags: ['a', 'b'],
      meta: { count: 2, items: [{ id: 1 }, { id: 2 }] },
    };

    await db
      .insertInto('billing_effects')
      .values({
        idempotency_key: 'jsonb-insert-test',
        operation: 'retry_payment',
        invoice_id: null,
        customer_id: null,
        payload: { arr: [1, 2, 3], nested },
        result: [nested, { ok: true }],
        created_at: '2026-01-01T00:00:00.000Z',
      })
      .execute();

    const row = await db
      .selectFrom('billing_effects')
      .selectAll()
      .where('idempotency_key', '=', 'jsonb-insert-test')
      .executeTakeFirstOrThrow();

    assert.deepEqual(row.payload, { arr: [1, 2, 3], nested });
    assert.deepEqual(row.result, [nested, { ok: true }]);
  });

  it('round-trips JSONB arrays and nested objects on update', async () => {
    const db: Db = testDb.db;

    await db
      .insertInto('billing_effects')
      .values({
        idempotency_key: 'jsonb-update-test',
        operation: 'retry_payment',
        invoice_id: null,
        customer_id: null,
        payload: { before: true },
        result: { before: true },
        created_at: '2026-01-01T00:00:00.000Z',
      })
      .execute();

    const updatedPayload = { list: ['x', 'y'], nested: { z: [1, { w: 2 }] } };
    const updatedResult = [{ deep: { value: [1, 2, 3] } }, 'text'];

    await db
      .updateTable('billing_effects')
      .set({ payload: updatedPayload, result: updatedResult })
      .where('idempotency_key', '=', 'jsonb-update-test')
      .execute();

    const row = await db
      .selectFrom('billing_effects')
      .selectAll()
      .where('idempotency_key', '=', 'jsonb-update-test')
      .executeTakeFirstOrThrow();

    assert.deepEqual(row.payload, updatedPayload);
    assert.deepEqual(row.result, updatedResult);
  });

  it('compiles JSONB columns to string parameters', async () => {
    const db: Db = testDb.db;
    const compiled = db
      .insertInto('billing_effects')
      .values({
        idempotency_key: 'compiled-check',
        operation: 'retry_payment',
        invoice_id: null,
        customer_id: null,
        payload: { arr: [1, 2], nested: { x: [3, 4] } },
        result: [{ deep: true }],
        created_at: '2026-01-01T00:00:00.000Z',
      })
      .compile();

    // payload and result are the 5th and 6th parameters (0-based: 4 and 5).
    assert.equal(typeof compiled.parameters[4], 'string');
    assert.equal(typeof compiled.parameters[5], 'string');
    assert.deepEqual(JSON.parse(compiled.parameters[4] as string), { arr: [1, 2], nested: { x: [3, 4] } });
    assert.deepEqual(JSON.parse(compiled.parameters[5] as string), [{ deep: true }]);

    // A non-JSONB column such as operation remains a plain string, not double-encoded.
    assert.equal(compiled.parameters[1], 'retry_payment');
  });

  it('round-trips JSONB facts arrays with nested objects', async () => {
    const db: Db = testDb.db;

    // Requires an existing case row; use the seeded historical case id.
    await db
      .insertInto('dossiers')
      .values({
        id: 'dos_jsonb_test',
        case_id: 'case_seed_s4_hist',
        facts: [
          { id: 'E1', kind: 'customer', statement: 'nested', value: { a: [1, 2], b: { c: 'd' } } },
        ],
        created_at: '2026-01-01T00:00:00.000Z',
      })
      .execute();

    const row = await db
      .selectFrom('dossiers')
      .selectAll()
      .where('id', '=', 'dos_jsonb_test')
      .executeTakeFirstOrThrow();

    assert.equal(row.facts.length, 1);
    assert.deepEqual(row.facts[0]?.value, { a: [1, 2], b: { c: 'd' } });

    // cleanup
    await db.deleteFrom('dossiers').where('id', '=', 'dos_jsonb_test').execute();
  });
});
