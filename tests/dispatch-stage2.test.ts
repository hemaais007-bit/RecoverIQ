import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { advanceSimDays, getSimNow } from '../src/db/clock.ts';
import { SIM_START } from '../src/domain/scenarios.ts';
import {
  commitAction,
  commitCase,
  decideReviewTask,
  dispatchOutbox,
  getCaseActions,
  getCaseTasks,
  markInvoicePaid,
  reconcileAction,
  runCaseForInvoice,
  runScenario,
} from '../src/orchestrator/index.ts';
import { createBillingAdapter } from '../src/tools/billing-adapter.ts';
import { MockModelClient } from '../src/model/mock.ts';
import type { Db } from '../src/db/schema.ts';
import {
  ScriptedModel,
  approveAll,
  createSeededDb,
  messageRec,
  pauseRec,
} from './helpers/stage2.ts';

const mock = new MockModelClient();

async function rejectsWithCode(promise: Promise<unknown>, code: string): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof Error, `expected Error, got ${String(error)}`);
    assert.equal((error as { code?: string }).code, code);
    return error;
  }
  assert.fail(`expected error code ${code}`);
}

async function paymentCount(db: Db, invoiceId: string, status?: 'succeeded' | 'failed'): Promise<number> {
  let query = db.selectFrom('payments').selectAll().where('invoice_id', '=', invoiceId);
  if (status) query = query.where('status', '=', status);
  return (await query.execute()).length;
}

/** Scenario 2 without injection, scripted to a single card-update message. */
async function runSingleMessageCase(db: Db) {
  const scripted = new ScriptedModel(
    () => ({ recommendations: [messageRec('card_update_request', ['E3', 'E5', 'E8'])] }),
    (input) => approveAll(input),
  );
  const result = await runCaseForInvoice(
    db,
    { customerId: 'cus_priya_sharma', invoiceId: 'inv_s2_2001' },
    { model: scripted },
  );
  const action = result.actions[0];
  assert.ok(action);
  return { scripted, result, action };
}

describe('scenario 3 — already paid', () => {
  it('"Customer just paid" before commit cancels every pending action, task and outbox entry and sends nothing', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'already_paid', { model: mock });
      assert.equal(result.status, 'open');
      assert.equal(result.actions.length, 2);
      assert.ok(result.actions.every((action) => action.status === 'approved'));
      assert.deepEqual(result.actions.map((action) => action.type).sort(), ['retry_payment', 'send_message']);

      const paymentsBefore = await paymentCount(db, 'inv_s3_3001', 'succeeded');
      const paid = await markInvoicePaid(db, { invoiceId: 'inv_s3_3001' });
      assert.equal(paid.alreadyPaid, false);
      assert.equal(paid.invoice.status, 'paid');
      assert.equal(paid.invoice.paid_at, SIM_START);
      assert.equal(paid.cancelled.cancelledActionIds.length, 2);
      assert.deepEqual(paid.cancelled.cancelledOutboxIds, []);
      assert.equal(await paymentCount(db, 'inv_s3_3001', 'succeeded'), paymentsBefore + 1);

      const after = await getCaseActions(db, result.caseId);
      assert.ok(after.every((action) => action.status === 'cancelled'));
      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'already_paid');
      assert.equal(caseRow.closed_at, SIM_START);

      // Nothing was queued, sent or charged; committing afterwards does nothing.
      const commit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(commit.commitResults.length, 0);
      assert.equal(commit.dispatch.processed, 0);
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
      assert.equal((await getCaseTasks(db, result.caseId)).length, 0);

      const traces = await db.selectFrom('agent_traces').selectAll().where('case_id', '=', result.caseId).execute();
      assert.ok(traces.some((trace) => trace.decision === 'cancelled'));
      assert.ok(traces.some((trace) => trace.step === 'case_closed' && trace.decision === 'already_paid'));

      // Pressing the button again is idempotent.
      const again = await markInvoicePaid(db, { invoiceId: 'inv_s3_3001' });
      assert.equal(again.alreadyPaid, true);
      assert.equal(again.cancelled.cancelledActionIds.length, 0);
      assert.equal(await paymentCount(db, 'inv_s3_3001', 'succeeded'), paymentsBefore + 1);
    } finally {
      await close();
    }
  });

  it('a payment that arrives after safe commit enqueued outbox entries still cancels everything before dispatch', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'already_paid', { model: mock });
      const message = result.actions.find((action) => action.type === 'send_message')!;
      const retry = result.actions.find((action) => action.type === 'retry_payment')!;

      // Safe commit queues both outbox entries, but the dispatcher has not run yet.
      const msgCommit = await commitAction(db, message.id, { now: SIM_START });
      assert.equal(msgCommit.status, 'queued');
      const retryCommit = await commitAction(db, retry.id, { now: SIM_START });
      assert.equal(retryCommit.status, 'queued');
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 2);

      // The customer pays in the external billing system: invoice flips to paid
      // without going through our cancel helper, so the dispatcher's own recheck must catch it.
      await db
        .updateTable('invoices')
        .set({ status: 'paid', paid_at: SIM_START })
        .where('id', '=', 'inv_s3_3001')
        .execute();

      const dispatch = await dispatchOutbox(db, { now: SIM_START });
      assert.equal(dispatch.dispatched.length, 0);
      assert.equal(dispatch.needsReconciliation.length, 0);
      // Whatever order the entries are processed in (same created_at, random ids), the paid-invoice
      // recheck cancels every unresolved action and every queued entry; nothing is sent or left pending.
      assert.equal(dispatch.processed, 2);
      assert.equal(dispatch.cancelled.length + dispatch.skippedNotDue.length, 2);
      assert.ok(dispatch.cancelled.length >= 1);
      assert.equal(dispatch.skipped.length, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);

      const after = await getCaseActions(db, result.caseId);
      assert.ok(after.every((action) => action.status === 'cancelled'));
      const outbox = await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute();
      assert.ok(outbox.every((row) => row.status === 'cancelled'));
      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'already_paid');

      // Even after advancing 3 days nothing is dispatched (the retry entry was cancelled).
      await advanceSimDays(db, 3);
      const later = await dispatchOutbox(db, { now: await getSimNow(db) });
      assert.equal(later.processed, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
      assert.equal(await paymentCount(db, 'inv_s3_3001', 'succeeded'), 0);
    } finally {
      await close();
    }
  });

  it('safe commit rechecks payment status under the invoice lock: a paid invoice cancels the case with no outbox entry', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'already_paid', { model: mock });
      // Payment arrives externally between verification and commit (no cancel helper involved).
      await db
        .updateTable('invoices')
        .set({ status: 'paid', paid_at: SIM_START })
        .where('id', '=', 'inv_s3_3001')
        .execute();

      const commit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(commit.commitResults.length, 1);
      assert.equal(commit.commitResults[0]?.status, 'cancelled_invoice_paid');
      assert.equal(commit.dispatch.processed, 0);
      assert.equal(commit.caseStatus, 'closed');
      assert.equal(commit.closeReason, 'already_paid');
      const after = await getCaseActions(db, result.caseId);
      assert.ok(after.every((action) => action.status === 'cancelled'));
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
    } finally {
      await close();
    }
  });
});

describe('scenario 1 timing — retry waits for the injected clock', () => {
  it('dispatches the reminder now, skips the retry until +3 days, then charges once and closes the case as recovered', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'insufficient_funds', { model: mock });
      const retry = result.actions.find((action) => action.type === 'retry_payment')!;
      const reminder = result.actions.find((action) => action.type === 'send_message')!;

      const committed = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(committed.commitResults.length, 2);
      assert.ok(committed.commitResults.every((entry) => entry.status === 'queued'));
      assert.equal(committed.dispatch.dispatched.length, 1);
      assert.equal(committed.dispatch.skippedNotDue.length, 1);
      assert.equal(committed.caseStatus, 'open'); // retry is approved and still queued

      let actions = await getCaseActions(db, result.caseId);
      assert.equal(actions.find((action) => action.id === reminder.id)?.status, 'committed');
      assert.equal(actions.find((action) => action.id === retry.id)?.status, 'approved');
      const outboxAfterCommit = await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).orderBy('id').execute();
      const retryOutbox = outboxAfterCommit.find((row) => row.operation === 'retry_payment')!;
      const reminderOutbox = outboxAfterCommit.find((row) => row.operation === 'send_message')!;
      assert.equal(retryOutbox.status, 'pending');
      assert.equal(retryOutbox.attempts, 0);
      assert.equal(reminderOutbox.status, 'dispatched');
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 1);
      assert.equal((await db.selectFrom('invoices').selectAll().where('id', '=', 'inv_s1_1001').executeTakeFirstOrThrow()).status, 'open');

      // Running again at the same simulated time still does not charge.
      const early = await dispatchOutbox(db, { now: SIM_START });
      assert.equal(early.dispatched.length, 0);
      assert.deepEqual(early.skippedNotDue, [retryOutbox.id]);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 1);

      // Advance the simulated clock by 3 days and dispatch.
      const nowPlusThree = await advanceSimDays(db, 3);
      assert.equal(nowPlusThree, '2027-01-02T10:00:00.000Z');
      const due = await dispatchOutbox(db, { now: nowPlusThree });
      assert.equal(due.processed, 1);
      assert.deepEqual(due.dispatched, [retryOutbox.id]);
      assert.equal(due.skippedNotDue.length, 0);

      actions = await getCaseActions(db, result.caseId);
      assert.equal(actions.find((action) => action.id === retry.id)?.status, 'committed');
      const invoice = await db.selectFrom('invoices').selectAll().where('id', '=', 'inv_s1_1001').executeTakeFirstOrThrow();
      assert.equal(invoice.status, 'paid');
      assert.equal(invoice.paid_at, nowPlusThree);
      assert.equal(await paymentCount(db, 'inv_s1_1001', 'succeeded'), 1);
      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'recovered');
      const effects = await db.selectFrom('billing_effects').selectAll().execute();
      assert.equal(effects.length, 2);
      const retryEffect = effects.find((effect) => effect.operation === 'retry_payment')!;
      assert.equal(retryEffect.idempotency_key, retry.idempotency_key);
      assert.equal((retryEffect.result as { outcome: string; simulated: boolean }).outcome, 'succeeded');
      assert.equal((retryEffect.result as { outcome: string; simulated: boolean }).simulated, true);
      const finalOutbox = await db.selectFrom('outbox').selectAll().where('action_id', '=', retry.id).executeTakeFirstOrThrow();
      assert.equal(finalOutbox.status, 'dispatched');
      assert.equal(finalOutbox.attempts, 1);
      assert.equal(finalOutbox.dispatched_at, nowPlusThree);

      // Duplicate dispatcher run: no pending rows, no extra charge.
      const duplicate = await dispatchOutbox(db, { now: nowPlusThree });
      assert.equal(duplicate.processed, 0);
      assert.equal(await paymentCount(db, 'inv_s1_1001', 'succeeded'), 1);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 2);
    } finally {
      await close();
    }
  });
});

describe('duplicate prevention and atomic safe commit', () => {
  it('adapter success followed by a crash before the DB update: re-dispatch with the same key produces one effect', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { result, action } = await runSingleMessageCase(db);
      const queued = await commitAction(db, action.id, { now: SIM_START });
      assert.equal(queued.status, 'queued');
      const row = await db.selectFrom('outbox').selectAll().where('action_id', '=', action.id).executeTakeFirstOrThrow();
      const payload = row.payload;

      // Simulate: adapter applied the effect, then the process crashed before updating outbox/action.
      const adapter = createBillingAdapter(db);
      const effect = await adapter.sendMessage(row.idempotency_key, payload, SIM_START);
      assert.equal(effect.delivered, true);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 1);
      let current = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === action.id)!;
      assert.equal(current.status, 'approved');
      assert.equal((await db.selectFrom('outbox').selectAll().where('id', '=', row.id).executeTakeFirstOrThrow()).status, 'pending');

      // The dispatcher retries the same outbox entry with the same idempotency key.
      const dispatch = await dispatchOutbox(db, { now: SIM_START });
      assert.equal(dispatch.dispatched.length, 1);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 1);
      current = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === action.id)!;
      assert.equal(current.status, 'committed');
      assert.equal((await db.selectFrom('outbox').selectAll().where('id', '=', row.id).executeTakeFirstOrThrow()).status, 'dispatched');
      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'not_recovered');

      // And a further run does nothing.
      const third = await dispatchOutbox(db, { now: SIM_START });
      assert.equal(third.processed, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 1);
    } finally {
      await close();
    }
  });

  it('safe commit is atomic: a failing outbox insert rolls back the policy decision, traces and action state', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { result, action } = await runSingleMessageCase(db);
      const decisionsBefore = await db.selectFrom('policy_decisions').selectAll().where('action_id', '=', action.id).execute();
      const tracesBefore = await db.selectFrom('agent_traces').selectAll().where('case_id', '=', result.caseId).execute();

      // Force the outbox insert to fail via a unique idempotency-key collision with another action's entry.
      await db
        .insertInto('proposed_actions')
        .values({
          id: 'act_conflict_slot',
          case_id: result.caseId,
          customer_id: action.customer_id,
          invoice_id: action.invoice_id,
          round: 2,
          type: 'send_message',
          status: 'rejected',
          terms: { type: 'send_message', messageType: 'payment_reminder' },
          reason: 'placeholder for outbox collision',
          evidence_ids: ['E3', 'E5'],
          idempotency_key: 'idem:act_conflict_slot',
          source: 'mock',
          verifier_verdict: null,
          verifier_reason: null,
          created_at: SIM_START,
          updated_at: SIM_START,
        })
        .execute();
      await db
        .insertInto('outbox')
        .values({
          id: 'out_conflict_slot',
          case_id: result.caseId,
          action_id: 'act_conflict_slot',
          idempotency_key: action.idempotency_key,
          operation: 'send_message',
          payload: {
            actionId: 'act_conflict_slot',
            caseId: result.caseId,
            customerId: action.customer_id,
            invoiceId: action.invoice_id,
            terms: { type: 'send_message', messageType: 'payment_reminder' },
          },
          status: 'pending',
          attempts: 0,
          last_error: null,
          created_at: SIM_START,
          updated_at: SIM_START,
          dispatched_at: null,
        })
        .execute();

      await assert.rejects(() => commitAction(db, action.id, { now: SIM_START }));

      // Rolled back: action still approved, no outbox entry for it, no commit decision or trace persisted.
      const afterFailure = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === action.id)!;
      assert.equal(afterFailure.status, 'approved');
      assert.equal((await db.selectFrom('outbox').selectAll().where('action_id', '=', action.id).execute()).length, 0);
      assert.equal(
        (await db.selectFrom('policy_decisions').selectAll().where('action_id', '=', action.id).execute()).length,
        decisionsBefore.length,
      );
      assert.equal(
        (await db.selectFrom('policy_decisions').selectAll().where('action_id', '=', action.id).where('trigger', '=', 'commit').execute()).length,
        0,
      );
      assert.equal(
        (await db.selectFrom('agent_traces').selectAll().where('case_id', '=', result.caseId).execute()).length,
        tracesBefore.length,
      );
      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'open');

      // Remove the conflicting row and try again: commit succeeds.
      await db.deleteFrom('outbox').where('id', '=', 'out_conflict_slot').execute();
      await db.deleteFrom('proposed_actions').where('id', '=', 'act_conflict_slot').execute();
      const retried = await commitAction(db, action.id, { now: SIM_START });
      assert.equal(retried.status, 'queued');
      const outboxRow = await db.selectFrom('outbox').selectAll().where('action_id', '=', action.id).executeTakeFirstOrThrow();
      assert.equal(outboxRow.status, 'pending');
      assert.equal(outboxRow.idempotency_key, action.idempotency_key);
      const commitDecision = await db
        .selectFrom('policy_decisions')
        .selectAll()
        .where('action_id', '=', action.id)
        .where('trigger', '=', 'commit')
        .executeTakeFirstOrThrow();
      assert.equal(commitDecision.outcome, 'pass');
      const safeCommitTrace = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', result.caseId)
        .where('step', '=', 'safe_commit')
        .executeTakeFirstOrThrow();
      assert.equal(safeCommitTrace.decision, 'queued');

      // Re-committing an already queued action returns the existing entry without creating a second one.
      const again = await commitAction(db, action.id, { now: SIM_START });
      assert.equal(again.status, 'already_queued');
      assert.equal((await db.selectFrom('outbox').selectAll().where('action_id', '=', action.id).execute()).length, 1);
      const dispatch = await dispatchOutbox(db, { now: SIM_START });
      assert.equal(dispatch.dispatched.length, 1);
      const third = await commitAction(db, action.id, { now: SIM_START });
      assert.equal(third.status, 'already_committed');
    } finally {
      await close();
    }
  });
});

describe('dispatcher timeouts and reconciliation', () => {
  async function scenario1WithRetryNeedingReconciliation(db: Db, timeoutMode: 'before_effect' | 'after_effect') {
    const result = await runScenario(db, 'insufficient_funds', { model: mock });
    const retry = result.actions.find((action) => action.type === 'retry_payment')!;
    const reminder = result.actions.find((action) => action.type === 'send_message')!;
    await commitCase(db, result.caseId, { now: SIM_START });
    const nowPlusThree = await advanceSimDays(db, 3);
    const faulty = createBillingAdapter(db, {
      faults: { timeoutMode, timeoutOperations: ['retry_payment'] },
    });
    const dispatch = await dispatchOutbox(db, { now: nowPlusThree, adapter: faulty });
    return { result, retry, reminder, nowPlusThree, dispatch };
  }

  it('timeout before effect -> needs_reconciliation; failed lookup stays unresolved; healthy reconcile resends once with the same key', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { result, retry, nowPlusThree, dispatch } = await scenario1WithRetryNeedingReconciliation(db, 'before_effect');
      assert.equal(dispatch.dispatched.length, 0);
      assert.equal(dispatch.needsReconciliation.length, 1);
      assert.equal(dispatch.cancelled.length, 0);
      assert.equal(dispatch.held.length, 0);

      let action = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === retry.id)!;
      assert.equal(action.status, 'needs_reconciliation');
      let outboxRow = await db.selectFrom('outbox').selectAll().where('action_id', '=', retry.id).executeTakeFirstOrThrow();
      assert.equal(outboxRow.status, 'needs_reconciliation');
      assert.equal(outboxRow.attempts, 1);
      assert.match(outboxRow.last_error ?? '', /timeout/i);
      let caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'held');
      // No retry effect, no payment: the adapter timed out before doing anything.
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 1); // reminder only
      assert.equal(await paymentCount(db, 'inv_s1_1001', 'succeeded'), 0);
      assert.equal((await db.selectFrom('invoices').selectAll().where('id', '=', 'inv_s1_1001').executeTakeFirstOrThrow()).status, 'open');

      // Dispatching again does NOT blindly retry: the entry is no longer pending.
      const blind = await dispatchOutbox(db, { now: nowPlusThree });
      assert.equal(blind.processed, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 1);

      // Reconciliation lookup fails: leave the action unresolved, change nothing.
      const blindLookup = createBillingAdapter(db, { faults: { lookupFailure: true } });
      const unresolved = await reconcileAction(db, retry.id, { now: nowPlusThree, adapter: blindLookup });
      assert.equal(unresolved.status, 'unresolved');
      action = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === retry.id)!;
      assert.equal(action.status, 'needs_reconciliation');
      outboxRow = await db.selectFrom('outbox').selectAll().where('action_id', '=', retry.id).executeTakeFirstOrThrow();
      assert.equal(outboxRow.status, 'needs_reconciliation');
      assert.equal(await paymentCount(db, 'inv_s1_1001', 'succeeded'), 0);
      const unresolvedTrace = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', result.caseId)
        .where('step', '=', 'reconcile')
        .executeTakeFirstOrThrow();
      assert.equal(unresolvedTrace.decision, 'unresolved');

      // Healthy reconciliation: no effect exists -> payment + policy rechecked -> resend with the SAME key.
      const reconciled = await reconcileAction(db, retry.id, { now: nowPlusThree });
      assert.equal(reconciled.status, 'committed');
      assert.equal(reconciled.effect?.outcome, 'succeeded');

      action = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === retry.id)!;
      assert.equal(action.status, 'committed');
      outboxRow = await db.selectFrom('outbox').selectAll().where('action_id', '=', retry.id).executeTakeFirstOrThrow();
      assert.equal(outboxRow.status, 'dispatched');
      assert.equal(outboxRow.attempts, 2);
      assert.equal(outboxRow.dispatched_at, nowPlusThree);
      assert.equal(outboxRow.last_error, null);
      assert.equal(outboxRow.idempotency_key, retry.idempotency_key);
      assert.equal(await paymentCount(db, 'inv_s1_1001', 'succeeded'), 1);
      const invoice = await db.selectFrom('invoices').selectAll().where('id', '=', 'inv_s1_1001').executeTakeFirstOrThrow();
      assert.equal(invoice.status, 'paid');
      const effects = await db.selectFrom('billing_effects').selectAll().execute();
      assert.equal(effects.length, 2);
      assert.equal(effects.filter((effect) => effect.operation === 'retry_payment').length, 1);
      assert.equal(effects.find((effect) => effect.operation === 'retry_payment')?.idempotency_key, retry.idempotency_key);
      caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'recovered');

      const decisions = await db.selectFrom('policy_decisions').selectAll().where('action_id', '=', retry.id).where('trigger', '=', 'reconcile').execute();
      assert.equal(decisions.length, 1);
      assert.equal(decisions[0]?.outcome, 'pass');
      const reconcileTraces = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', result.caseId)
        .where('step', '=', 'reconcile')
        .orderBy('seq', 'asc')
        .execute();
      assert.deepEqual(reconcileTraces.map((trace) => trace.decision), ['unresolved', 'committed']);

      // Already resolved: reconciling again is rejected, and no further effect happens.
      await rejectsWithCode(reconcileAction(db, retry.id, { now: nowPlusThree }), 'INVALID_STATE');
      assert.equal(await paymentCount(db, 'inv_s1_1001', 'succeeded'), 1);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 2);
    } finally {
      await close();
    }
  });

  it('timeout after effect (charge succeeded) -> reconcile finds the effect and commits without a second charge', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { result, retry, nowPlusThree, dispatch } = await scenario1WithRetryNeedingReconciliation(db, 'after_effect');
      assert.equal(dispatch.needsReconciliation.length, 1);

      // The effect is real even though the dispatcher saw a timeout.
      assert.equal(await paymentCount(db, 'inv_s1_1001', 'succeeded'), 1);
      assert.equal((await db.selectFrom('invoices').selectAll().where('id', '=', 'inv_s1_1001').executeTakeFirstOrThrow()).status, 'paid');
      const effectsBefore = await db.selectFrom('billing_effects').selectAll().where('operation', '=', 'retry_payment').execute();
      assert.equal(effectsBefore.length, 1);
      let action = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === retry.id)!;
      assert.equal(action.status, 'needs_reconciliation');

      const reconciled = await reconcileAction(db, retry.id, { now: nowPlusThree });
      assert.equal(reconciled.status, 'committed');
      assert.equal(reconciled.effect?.outcome, 'succeeded');

      action = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === retry.id)!;
      assert.equal(action.status, 'committed');
      const outboxRow = await db.selectFrom('outbox').selectAll().where('action_id', '=', retry.id).executeTakeFirstOrThrow();
      assert.equal(outboxRow.status, 'dispatched');
      assert.equal(outboxRow.attempts, 1); // no resend call was made
      assert.equal(outboxRow.dispatched_at, nowPlusThree);
      // Still exactly one charge and one retry effect.
      assert.equal(await paymentCount(db, 'inv_s1_1001', 'succeeded'), 1);
      assert.equal((await db.selectFrom('billing_effects').selectAll().where('operation', '=', 'retry_payment').execute()).length, 1);
      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'recovered');
      const trace = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', result.caseId)
        .where('step', '=', 'reconcile')
        .executeTakeFirstOrThrow();
      assert.equal(trace.decision, 'committed');
      assert.match(trace.reason ?? '', /existing effect/i);
    } finally {
      await close();
    }
  });

  it('reconcile with no effect and a now-paid invoice cancels without resending', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { result, retry, nowPlusThree } = await scenario1WithRetryNeedingReconciliation(db, 'before_effect');
      const paymentsBefore = await paymentCount(db, 'inv_s1_1001', 'succeeded');

      const paid = await markInvoicePaid(db, { invoiceId: 'inv_s1_1001' });
      assert.equal(paid.invoice.status, 'paid');
      // A needs_reconciliation action is NOT cancelled by "Customer just paid": its effect is unknown.
      assert.equal(paid.cancelled.cancelledActionIds.includes(retry.id), false);
      let action = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === retry.id)!;
      assert.equal(action.status, 'needs_reconciliation');
      assert.equal(await paymentCount(db, 'inv_s1_1001', 'succeeded'), paymentsBefore + 1); // the customer's payment

      const reconciled = await reconcileAction(db, retry.id, { now: nowPlusThree });
      assert.equal(reconciled.status, 'cancelled');
      action = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === retry.id)!;
      assert.equal(action.status, 'cancelled');
      const outboxRow = await db.selectFrom('outbox').selectAll().where('action_id', '=', retry.id).executeTakeFirstOrThrow();
      assert.equal(outboxRow.status, 'cancelled');
      assert.equal(outboxRow.last_error, 'invoice_paid');
      // No resend, no charge, no retry effect.
      assert.equal(await paymentCount(db, 'inv_s1_1001', 'succeeded'), paymentsBefore + 1);
      assert.equal((await db.selectFrom('billing_effects').selectAll().where('operation', '=', 'retry_payment').execute()).length, 0);
      const decisions = await db.selectFrom('policy_decisions').selectAll().where('action_id', '=', retry.id).where('trigger', '=', 'reconcile').execute();
      assert.equal(decisions.length, 0); // policy was not even reached
      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      // The reminder was committed, then the customer paid externally: externally recovered (not a recovery payment).
      assert.equal(caseRow.close_reason, 'externally_recovered');
    } finally {
      await close();
    }
  });

  it('reconcile with no effect and a policy that now fails cancels instead of resending', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { result, retry, nowPlusThree } = await scenario1WithRetryNeedingReconciliation(db, 'before_effect');
      // The invoice data becomes inconsistent after the original verification (currency no longer supported).
      await db.updateTable('invoices').set({ currency: 'USD' }).where('id', '=', 'inv_s1_1001').execute();

      const reconciled = await reconcileAction(db, retry.id, { now: nowPlusThree });
      assert.equal(reconciled.status, 'cancelled');
      assert.match(reconciled.detail, /data_hold/);
      assert.match(reconciled.detail, /R8_CURRENCY_UNSUPPORTED/);

      const action = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === retry.id)!;
      assert.equal(action.status, 'cancelled');
      const outboxRow = await db.selectFrom('outbox').selectAll().where('action_id', '=', retry.id).executeTakeFirstOrThrow();
      assert.equal(outboxRow.status, 'cancelled');
      assert.match(outboxRow.last_error ?? '', /policy_recheck_data_hold/);
      assert.equal(await paymentCount(db, 'inv_s1_1001', 'succeeded'), 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().where('operation', '=', 'retry_payment').execute()).length, 0);
      const decisions = await db.selectFrom('policy_decisions').selectAll().where('action_id', '=', retry.id).where('trigger', '=', 'reconcile').execute();
      assert.equal(decisions.length, 1);
      assert.equal(decisions[0]?.outcome, 'data_hold');
      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'not_recovered');
    } finally {
      await close();
    }
  });

  it('a human approval grant stays valid for a resend with the same idempotency key (no approval deadlock)', async () => {
    const { db, close } = await createSeededDb();
    try {
      const scripted = new ScriptedModel(
        () => ({ recommendations: [pauseRec(14, ['E2', 'E6'])] }),
        (input) => mock.verify(input),
      );
      const result = await runCaseForInvoice(
        db,
        { customerId: 'cus_vikram_rao', invoiceId: 'inv_x_6001' },
        { model: scripted },
      );
      const action = result.actions[0]!;
      const task = result.reviewTasks.find((entry) => entry.reason === 'approval_required')!;
      const decided = await decideReviewTask(db, {
        taskId: task.id,
        decision: 'approved',
        decidedBy: 'ops@recoveriq.demo',
        model: scripted,
      });
      assert.equal(decided.action.status, 'approved');

      // Dispatch times out before the effect -> needs_reconciliation.
      const committed = await commitCase(db, result.caseId, {
        now: SIM_START,
        faults: { timeoutMode: 'before_effect', timeoutOperations: ['offer_pause'] },
      });
      assert.equal(committed.dispatch.needsReconciliation.length, 1);
      let current = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === action.id)!;
      assert.equal(current.status, 'needs_reconciliation');
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);

      // Reconcile: no effect, invoice open, kernel rerun still satisfied by the SAME grant -> resend once with the same key.
      const reconciled = await reconcileAction(db, action.id, { now: SIM_START });
      assert.equal(reconciled.status, 'committed');
      current = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === action.id)!;
      assert.equal(current.status, 'committed');
      const effects = await db.selectFrom('billing_effects').selectAll().execute();
      assert.equal(effects.length, 1);
      assert.equal(effects[0]?.operation, 'offer_pause');
      assert.equal(effects[0]?.idempotency_key, action.idempotency_key);
      const reconcileDecision = await db
        .selectFrom('policy_decisions')
        .selectAll()
        .where('action_id', '=', action.id)
        .where('trigger', '=', 'reconcile')
        .executeTakeFirstOrThrow();
      assert.equal(reconcileDecision.outcome, 'pass');
      assert.equal(reconcileDecision.satisfied_approval_id, decided.grantId);
      assert.equal((await db.selectFrom('approvals').selectAll().where('action_id', '=', action.id).execute()).length, 1);
      assert.equal((await db.selectFrom('human_review_tasks').selectAll().where('case_id', '=', result.caseId).execute()).length, 1);
      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'not_recovered');
    } finally {
      await close();
    }
  });
});

describe('definitive adapter failures at dispatch', () => {
  it('a definitive adapter error (INVALID_STATE) holds the action, cancels the outbox entry and never retries blindly', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { result, action } = await runSingleMessageCase(db);
      const committed = await commitCase(db, result.caseId, {
        now: SIM_START,
        faults: { declineWith: 'INVALID_STATE', declineOperations: ['send_message'] },
      });
      assert.equal(committed.commitResults[0]?.status, 'queued');
      assert.equal(committed.dispatch.held.length, 1);
      assert.equal(committed.dispatch.dispatched.length, 0);
      assert.equal(committed.dispatch.needsReconciliation.length, 0);
      assert.equal(committed.caseStatus, 'held');

      const after = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === action.id)!;
      assert.equal(after.status, 'held');
      const outboxRow = await db.selectFrom('outbox').selectAll().where('action_id', '=', action.id).executeTakeFirstOrThrow();
      assert.equal(outboxRow.status, 'cancelled');
      assert.match(outboxRow.last_error ?? '', /INVALID_STATE/);
      const tasks = await getCaseTasks(db, result.caseId);
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0]?.reason, 'dispatch_failed');
      assert.equal(tasks[0]?.status, 'open');
      assert.equal(tasks[0]?.action_id, action.id);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);

      // No blind retry: the dispatcher has nothing pending, and reconcile refuses non-reconciliation actions.
      const again = await dispatchOutbox(db, { now: SIM_START });
      assert.equal(again.processed, 0);
      await rejectsWithCode(reconcileAction(db, action.id, { now: SIM_START }), 'INVALID_STATE');
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
      const trace = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', result.caseId)
        .where('step', '=', 'dispatch')
        .executeTakeFirstOrThrow();
      assert.equal(trace.decision, 'held');
    } finally {
      await close();
    }
  });

  it('an adapter CONFLICT (invoice already paid at the adapter) cancels the action and sends nothing', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { result, action } = await runSingleMessageCase(db);
      const committed = await commitCase(db, result.caseId, {
        now: SIM_START,
        faults: { declineWith: 'CONFLICT', declineOperations: ['send_message'] },
      });
      assert.equal(committed.dispatch.cancelled.length, 1);
      assert.equal(committed.dispatch.dispatched.length, 0);
      assert.equal(committed.dispatch.needsReconciliation.length, 0);
      const after = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === action.id)!;
      assert.equal(after.status, 'cancelled');
      const outboxRow = await db.selectFrom('outbox').selectAll().where('action_id', '=', action.id).executeTakeFirstOrThrow();
      assert.equal(outboxRow.status, 'cancelled');
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
      assert.equal(committed.caseStatus, 'closed');
      assert.equal(committed.closeReason, 'not_recovered');
    } finally {
      await close();
    }
  });
});
