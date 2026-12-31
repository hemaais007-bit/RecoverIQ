import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { advanceSimDays } from '../src/db/clock.ts';
import { SIM_START } from '../src/domain/scenarios.ts';
import { classifyRecovery, type RecoveryEvidence } from '../src/domain/recovery.ts';
import type { CloseReason } from '../src/domain/types.ts';
import {
  commitCase,
  dispatchOutbox,
  getRecoverySummary,
  markInvoicePaid,
  reconcileAction,
  runCaseForInvoice,
  runScenario,
  settleCase,
} from '../src/orchestrator/index.ts';
import { MockModelClient } from '../src/model/mock.ts';
import {
  ScriptedModel,
  approveAll,
  createSeededDb,
  retryRec,
} from './helpers/stage2.ts';

const mock = new MockModelClient();

function evidence(overrides: Partial<RecoveryEvidence>): RecoveryEvidence {
  return {
    invoiceStatus: 'open',
    succeededPayment: null,
    paidByCommittedRetry: false,
    interventions: [],
    actions: [],
    ...overrides,
  };
}

describe('recovery classification (pure)', () => {
  it('classifies successful retry payments as recovered, and external payments after interventions as externally recovered', () => {
    const committedRetry = [{ id: 'act_retry', type: 'retry_payment' as const, status: 'committed' as const }];
    // Successful recovery (retry) payment.
    assert.equal(
      classifyRecovery(
        evidence({
          invoiceStatus: 'paid',
          succeededPayment: {
            paymentId: 'pay_1',
            source: 'retry',
            actionId: 'act_retry',
            amountPaise: 149900,
            attemptedAt: SIM_START,
          },
          paidByCommittedRetry: true,
          interventions: [{ actionId: 'act_msg', type: 'send_message' }],
          actions: committedRetry,
        }),
      ),
      'recovered',
    );

    // External payment after a committed intervention (message/discount/pause/downgrade/retry attempt).
    for (const type of ['retry_payment', 'send_message', 'offer_discount', 'offer_pause', 'offer_downgrade'] as const) {
      assert.equal(
        classifyRecovery(
          evidence({
            invoiceStatus: 'paid',
            succeededPayment: {
              paymentId: 'pay_ext',
              source: 'external',
              actionId: null,
              amountPaise: 149900,
              attemptedAt: SIM_START,
            },
            paidByCommittedRetry: false,
            interventions: [{ actionId: 'act_x', type }],
            actions: [{ id: 'act_x', type, status: 'committed' }],
          }),
        ),
        'externally_recovered',
        `external payment after committed ${type}`,
      );
    }

    // External payment with NO committed intervention must not be counted as recovered.
    assert.equal(
      classifyRecovery(
        evidence({
          invoiceStatus: 'paid',
          succeededPayment: {
            paymentId: 'pay_ext',
            source: 'external',
            actionId: null,
            amountPaise: 149900,
            attemptedAt: SIM_START,
          },
          paidByCommittedRetry: false,
          interventions: [],
          actions: [{ id: 'act_retry', type: 'retry_payment', status: 'approved' }],
        }),
      ),
      'already_paid',
    );

    // A retry-sourced payment that is not linked to a committed retry action is never "recovered".
    assert.equal(
      classifyRecovery(
        evidence({
          invoiceStatus: 'paid',
          succeededPayment: {
            paymentId: 'pay_retry',
            source: 'retry',
            actionId: 'act_retry',
            amountPaise: 149900,
            attemptedAt: SIM_START,
          },
          paidByCommittedRetry: false,
          interventions: [],
          actions: [{ id: 'act_retry', type: 'retry_payment', status: 'needs_reconciliation' }],
        }),
      ),
      'already_paid',
    );
  });

  it('classifies unpaid cases as no_action or not_recovered', () => {
    assert.equal(classifyRecovery(evidence({})), 'no_action');
    assert.equal(
      classifyRecovery(evidence({ actions: [{ id: 'a', type: 'no_action', status: 'committed' }] })),
      'no_action',
    );
    assert.equal(
      classifyRecovery(evidence({ actions: [{ id: 'a', type: 'send_message', status: 'committed' }] })),
      'not_recovered',
    );
    assert.equal(
      classifyRecovery(evidence({ actions: [{ id: 'a', type: 'retry_payment', status: 'rejected' }] })),
      'not_recovered',
    );
  });
});

describe('recovery classification from preserved event history', () => {
  it('the seeded historical fixture is explicitly externally recovered; closed cases are never silently rewritten', async () => {
    const { db, close } = await createSeededDb();
    try {
      const hist = await db.selectFrom('cases').selectAll().where('id', '=', 'case_seed_s4_hist').executeTakeFirstOrThrow();
      assert.equal(hist.status, 'closed');
      assert.equal(hist.close_reason, 'externally_recovered');
      const histTrace = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', 'case_seed_s4_hist')
        .execute();
      assert.equal(histTrace.length, 1);
      const paid = await db.selectFrom('payments').selectAll().where('id', '=', 'pay_s4_4000_ok').executeTakeFirstOrThrow();
      assert.equal(paid.source, 'initial_attempt');
      assert.equal(paid.action_id, null);

      // Settling a closed case is a no-op: no new trace, no rewritten classification/timestamp.
      const before = await db.selectFrom('cases').selectAll().where('id', '=', 'case_seed_s4_hist').executeTakeFirstOrThrow();
      const settled = await settleCase(db, 'case_seed_s4_hist', '2028-01-01T00:00:00.000Z');
      assert.equal(settled.status, 'closed');
      assert.equal(settled.closeReason, 'externally_recovered');
      const after = await db.selectFrom('cases').selectAll().where('id', '=', 'case_seed_s4_hist').executeTakeFirstOrThrow();
      assert.deepEqual(after, before);
      assert.equal(
        (await db.selectFrom('agent_traces').selectAll().where('case_id', '=', 'case_seed_s4_hist').execute()).length,
        1,
      );

      // Seed metrics: 2 closed cases, 0 recovered, 1 externally recovered, 1 no_action. Rate is 0, not 1/2.
      const summary = await getRecoverySummary(db);
      assert.equal(summary.closedCases, 2);
      assert.equal(summary.byClassification.recovered, 0);
      assert.equal(summary.byClassification.externally_recovered, 1);
      assert.equal(summary.byClassification.already_paid, 0);
      assert.equal(summary.byClassification.no_action, 1);
      assert.equal(summary.byClassification.not_recovered, 0);
      assert.equal(summary.recoveryRate, 0);
      assert.equal(summary.recoveredRevenuePaise, 0);
      assert.equal(summary.externallyRecoveredRevenuePaise, 149900);
      assert.equal(summary.awaitingReviewCases, 0);
      assert.equal(summary.blockedCases, 0);
    } finally {
      await close();
    }
  });

  it('a successful retry payment is recovered revenue, with the payment linked to the committed retry action', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'insufficient_funds', { model: mock });
      const retry = result.actions.find((action) => action.type === 'retry_payment')!;
      await commitCase(db, result.caseId, { now: SIM_START });
      const dueAt = await advanceSimDays(db, 3);
      await dispatchOutbox(db, { now: dueAt });

      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'recovered');

      // Event history: the succeeded recovery payment carries source=retry and the retry action id.
      const succeeded = await db
        .selectFrom('payments')
        .selectAll()
        .where('invoice_id', '=', 'inv_s1_1001')
        .where('status', '=', 'succeeded')
        .execute();
      assert.equal(succeeded.length, 1);
      assert.equal(succeeded[0]?.source, 'retry');
      assert.equal(succeeded[0]?.action_id, retry.id);
      assert.equal(succeeded[0]?.amount_paise, 149900);

      const closedTrace = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', result.caseId)
        .where('step', '=', 'case_closed')
        .executeTakeFirstOrThrow();
      assert.equal(closedTrace.decision, 'recovered');
      const traceEvidence = (closedTrace.input as { evidence: RecoveryEvidence }).evidence;
      assert.equal(traceEvidence.invoiceStatus, 'paid');
      assert.equal(traceEvidence.paidByCommittedRetry, true);
      assert.equal(traceEvidence.succeededPayment?.source, 'retry');
      assert.equal(traceEvidence.succeededPayment?.paymentId, succeeded[0]?.id);
      assert.ok(traceEvidence.interventions.some((entry) => entry.type === 'retry_payment' && entry.actionId === retry.id));

      const summary = await getRecoverySummary(db);
      assert.equal(summary.closedCases, 3); // 2 seeded + this case
      assert.equal(summary.byClassification.recovered, 1);
      assert.equal(summary.byClassification.externally_recovered, 1);
      assert.equal(summary.byClassification.no_action, 1);
      assert.equal(summary.recoveryRate, 1 / 3);
      assert.equal(summary.recoveredRevenuePaise, 149900);
      assert.equal(summary.externallyRecoveredRevenuePaise, 149900); // historical only, kept separate
    } finally {
      await close();
    }
  });

  it('an external payment after a committed reminder is classified externally recovered, not recovered', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'insufficient_funds', { model: mock });
      const reminder = result.actions.find((action) => action.type === 'send_message')!;
      const retry = result.actions.find((action) => action.type === 'retry_payment')!;
      // Commit at T0: reminder is dispatched, retry is queued for +3 days.
      await commitCase(db, result.caseId, { now: SIM_START });
      // The customer pays before the retry is due.
      const paid = await markInvoicePaid(db, { invoiceId: 'inv_s1_1001' });
      assert.equal(paid.alreadyPaid, false);
      assert.equal(paid.cancelled.cancelledActionIds.includes(retry.id), true);
      assert.equal(paid.cancelled.cancelledActionIds.includes(reminder.id), false);

      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'externally_recovered');

      const external = await db
        .selectFrom('payments')
        .selectAll()
        .where('invoice_id', '=', 'inv_s1_1001')
        .where('status', '=', 'succeeded')
        .execute();
      assert.equal(external.length, 1);
      assert.equal(external[0]?.source, 'external');
      assert.equal(external[0]?.action_id, null);

      const closedTrace = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', result.caseId)
        .where('step', '=', 'case_closed')
        .executeTakeFirstOrThrow();
      const traceEvidence = (closedTrace.input as { evidence: RecoveryEvidence }).evidence;
      assert.equal(traceEvidence.paidByCommittedRetry, false);
      assert.equal(traceEvidence.succeededPayment?.source, 'external');
      assert.deepEqual(traceEvidence.interventions.map((entry) => entry.type), ['send_message']);
      assert.deepEqual(traceEvidence.actions.find((action) => action.id === retry.id), {
        id: retry.id,
        type: 'retry_payment',
        status: 'cancelled',
      });

      const summary = await getRecoverySummary(db);
      assert.equal(summary.closedCases, 3);
      assert.equal(summary.byClassification.recovered, 0);
      assert.equal(summary.byClassification.externally_recovered, 2);
      assert.equal(summary.recoveryRate, 0); // external payment does not inflate the recovery rate
      assert.equal(summary.recoveredRevenuePaise, 0);
      assert.equal(summary.externallyRecoveredRevenuePaise, 149900 + 149900);
    } finally {
      await close();
    }
  });

  it('a payment without any recovery intervention closes as already_paid and is excluded from recovery metrics', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'already_paid', { model: mock });
      await markInvoicePaid(db, { invoiceId: 'inv_s3_3001' });
      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'already_paid');

      const external = await db
        .selectFrom('payments')
        .selectAll()
        .where('invoice_id', '=', 'inv_s3_3001')
        .where('status', '=', 'succeeded')
        .execute();
      assert.equal(external.length, 1);
      assert.equal(external[0]?.source, 'external');

      const summary = await getRecoverySummary(db);
      assert.equal(summary.closedCases, 3);
      assert.equal(summary.byClassification.already_paid, 1);
      assert.equal(summary.byClassification.recovered, 0);
      assert.equal(summary.byClassification.externally_recovered, 1); // only the seeded historical case
      assert.equal(summary.recoveryRate, 0);
      assert.equal(summary.recoveredRevenuePaise, 0);
      assert.equal(summary.externallyRecoveredRevenuePaise, 149900);
    } finally {
      await close();
    }
  });

  it('a declined retry is not_recovered, and a later external payment does not silently rewrite the closed classification', async () => {
    const { db, close } = await createSeededDb();
    try {
      const scripted = new ScriptedModel(
        () => ({ recommendations: [retryRec()] }),
        (input) => mock.verify(input),
      );
      const result = await runCaseForInvoice(
        db,
        { customerId: 'cus_rohan_verma', invoiceId: 'inv_s4_4001' },
        { model: scripted },
      );
      const retry = result.actions[0]!;
      assert.equal(retry.type, 'retry_payment');
      assert.equal(retry.status, 'approved');
      await commitCase(db, result.caseId, { now: SIM_START });
      const dueAt = await advanceSimDays(db, 3);
      await dispatchOutbox(db, { now: dueAt });

      // The adapter applied the effect but declined the card: the retry is committed, no money was collected.
      const failedRetry = await db
        .selectFrom('payments')
        .selectAll()
        .where('invoice_id', '=', 'inv_s4_4001')
        .where('status', '=', 'failed')
        .orderBy('attempted_at', 'desc')
        .executeTakeFirstOrThrow();
      assert.equal(failedRetry.source, 'retry');
      assert.equal(failedRetry.action_id, retry.id);
      assert.equal(failedRetry.failure_code, 'card_declined');
      let caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'not_recovered');

      // The customer later pays externally. The already-closed case is not rewritten; the new payment
      // is preserved in history with source=external.
      const paid = await markInvoicePaid(db, { invoiceId: 'inv_s4_4001' });
      assert.equal(paid.invoice.status, 'paid');
      caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.close_reason, 'not_recovered');
      const external = await db
        .selectFrom('payments')
        .selectAll()
        .where('invoice_id', '=', 'inv_s4_4001')
        .where('status', '=', 'succeeded')
        .execute();
      assert.equal(external.length, 1);
      assert.equal(external[0]?.source, 'external');

      const summary = await getRecoverySummary(db);
      assert.equal(summary.byClassification.recovered, 0);
      assert.equal(summary.byClassification.not_recovered, 1);
      // Neither the historical fixture nor this failed retry moved into recovered revenue.
      assert.equal(summary.recoveredRevenuePaise, 0);
    } finally {
      await close();
    }
  });

  it('reconciling a retried payment keeps the recovered classification and the retry-link in event history', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'insufficient_funds', { model: mock });
      const retry = result.actions.find((action) => action.type === 'retry_payment')!;
      await commitCase(db, result.caseId, { now: SIM_START });
      const dueAt = await advanceSimDays(db, 3);
      const { createBillingAdapter } = await import('../src/tools/billing-adapter.ts');
      const faulty = createBillingAdapter(db, { faults: { timeoutMode: 'after_effect', timeoutOperations: ['retry_payment'] } });
      await dispatchOutbox(db, { now: dueAt, adapter: faulty });
      const reconciled = await reconcileAction(db, retry.id, { now: dueAt });
      assert.equal(reconciled.status, 'committed');

      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.close_reason, 'recovered');
      const succeeded = await db
        .selectFrom('payments')
        .selectAll()
        .where('invoice_id', '=', 'inv_s1_1001')
        .where('status', '=', 'succeeded')
        .execute();
      assert.equal(succeeded.length, 1);
      assert.equal(succeeded[0]?.source, 'retry');
      assert.equal(succeeded[0]?.action_id, retry.id);

      const summary = await getRecoverySummary(db);
      const classifications: CloseReason[] = ['recovered', 'externally_recovered', 'already_paid', 'no_action', 'not_recovered'];
      for (const reason of classifications) {
        assert.equal(typeof summary.byClassification[reason], 'number');
      }
      assert.equal(summary.byClassification.recovered, 1);
      assert.equal(summary.recoveryRate, 1 / 3);
    } finally {
      await close();
    }
  });
});

// Keep helper import referenced.
void approveAll;
