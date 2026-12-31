/**
 * Stage 2 demonstration: scenarios 2 and 3 end to end.
 *
 *   MODEL_MODE=mock npm run demo            (uses DATABASE_URL if set)
 *   MODEL_MODE=mock npm run demo -- --pglite (in-memory PGlite, no database needed)
 *
 * MODEL_MODE must be set explicitly; the script never chooses a model for you.
 * Nothing here talks to Stripe or sends real messages/payments.
 */
import { closeDb, getDb } from '../src/db/client.ts';
import type { Db } from '../src/db/schema.ts';
import { resetDemo } from '../src/db/seed.ts';
import { createSchema } from '../src/db/schema.ts';
import { getSimNow } from '../src/db/clock.ts';
import {
  commitCase,
  markInvoicePaid,
  runScenario,
} from '../src/orchestrator/index.ts';
import { loadLocalEnv } from './load-env.ts';

loadLocalEnv();

function line(title: string): void {
  console.log(`\n=== ${title} ===`);
}

function printCase(result: Awaited<ReturnType<typeof runScenario>>): void {
  console.log(
    `case ${result.caseId} status=${result.status} closeReason=${result.closeReason ?? '-'} model=${result.modelMode}:${result.model} injectedUnsafe=${result.injectedUnsafe} analysisCalls=${result.analysisCalls} verificationCalls=${result.verificationCalls}`,
  );
  for (const action of result.actions) {
    console.log(
      `  action ${action.id} round=${action.round} type=${action.type} status=${action.status} source=${action.source} verifier=${action.verifier_verdict ?? '-'} terms=${JSON.stringify(action.terms)}`,
    );
    if (action.verifier_reason) console.log(`    verifier: ${action.verifier_reason}`);
  }
  for (const task of result.reviewTasks) {
    console.log(`  task ${task.id} reason=${task.reason} status=${task.status} action=${task.action_id ?? '-'} title="${task.title}"`);
  }
}

async function main(): Promise<void> {
  if (process.env.MODEL_MODE !== 'mock' && process.env.MODEL_MODE !== 'live') {
    console.error('Set MODEL_MODE=mock or MODEL_MODE=live explicitly before running the demo.');
    process.exitCode = 1;
    return;
  }
  const usePglite = process.argv.includes('--pglite') || !process.env.DATABASE_URL;

  let db: Db;
  let close: () => Promise<void>;
  if (usePglite) {
    const { createTestDb } = await import('../src/db/test-db.ts');
    const testDb = await createTestDb();
    db = testDb.db;
    close = testDb.close;
  } else {
    db = getDb();
    await createSchema(db);
    close = closeDb;
  }

  try {
    // ---------------- Scenario 2: stolen card with injected unsafe recommendation ----------------
    await resetDemo(db);
    line('Scenario 2: stolen card (main demo), inject unsafe recommendation = ON');
    const s2 = await runScenario(db, 'stolen_card');
    printCase(s2);

    line('Scenario 2: commit approved actions (safe commit + dispatcher)');
    const s2commit = await commitCase(db, s2.caseId);
    console.log('commit results:', JSON.stringify(s2commit.commitResults));
    console.log('dispatch:', JSON.stringify(s2commit.dispatch));
    console.log(`case status=${s2commit.caseStatus} closeReason=${s2commit.closeReason ?? '-'}`);

    const s2Effects = await db.selectFrom('billing_effects').selectAll().execute();
    for (const effect of s2Effects) {
      console.log(`  adapter effect ${effect.operation} key=${effect.idempotency_key} result=${JSON.stringify(effect.result)}`);
    }
    const s2Messages = await db.selectFrom('outbox').selectAll().where('operation', '=', 'send_message').execute();
    for (const message of s2Messages) {
      console.log(`  outbox ${message.status} message=${JSON.stringify(message.payload.message)}`);
    }
    const s2After = await db.selectFrom('proposed_actions').selectAll().where('case_id', '=', s2.caseId).orderBy('id').execute();
    for (const action of s2After) {
      console.log(`  ledger ${action.type} status=${action.status} source=${action.source} evidence=${JSON.stringify(action.evidence_ids)}`);
    }

    // ---------------- Scenario 3: already paid before commit ----------------
    await resetDemo(db);
    line('Scenario 3: already paid — run case, then "Customer just paid" BEFORE commit');
    const s3 = await runScenario(db, 'already_paid');
    printCase(s3);
    const paid = await markInvoicePaid(db, { invoiceId: 'inv_s3_3001' });
    console.log(`invoice ${paid.invoice.id} status=${paid.invoice.status} paidAt=${paid.invoice.paid_at} alreadyPaid=${paid.alreadyPaid}`);
    console.log(`cancelled actions=${JSON.stringify(paid.cancelled.cancelledActionIds)} outbox=${JSON.stringify(paid.cancelled.cancelledOutboxIds)} tasks=${JSON.stringify(paid.cancelled.cancelledTaskIds)}`);
    const s3After = await db.selectFrom('proposed_actions').selectAll().where('case_id', '=', s3.caseId).orderBy('id').execute();
    for (const action of s3After) console.log(`  ledger ${action.type} status=${action.status}`);
    const s3Commit = await commitCase(db, s3.caseId);
    console.log(`commit after payment: ${JSON.stringify(s3Commit.commitResults)} dispatch=${JSON.stringify(s3Commit.dispatch)} status=${s3Commit.caseStatus} closeReason=${s3Commit.closeReason ?? '-'}`);
    const s3Outbox = await db.selectFrom('outbox').selectAll().where('case_id', '=', s3.caseId).execute();
    console.log(`outbox rows for case: ${s3Outbox.length}; adapter effects: ${(await db.selectFrom('billing_effects').selectAll().execute()).length}`);
    const s3Case = await db.selectFrom('cases').selectAll().where('id', '=', s3.caseId).executeTakeFirstOrThrow();
    console.log(`case ${s3Case.id} status=${s3Case.status} closeReason=${s3Case.close_reason} simNow=${await getSimNow(db)}`);
  } finally {
    await close();
  }
}

main().catch((error) => {
  console.error('Demo failed:', error);
  process.exitCode = 1;
});
