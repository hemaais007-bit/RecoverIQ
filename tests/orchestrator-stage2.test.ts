import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SIM_START } from '../src/domain/scenarios.ts';
import { plusDays } from '../src/domain/time.ts';
import {
  commitCase,
  decideReviewTask,
  getCaseActions,
  getCaseTasks,
  rerunCase,
  runCaseForInvoice,
  runScenario,
} from '../src/orchestrator/index.ts';
import { MockModelClient } from '../src/model/mock.ts';
import type { AnalysisInput, VerificationInput } from '../src/model/types.ts';
import { ToolError } from '../src/tools/errors.ts';
import {
  ScriptedModel,
  approveAll,
  createSeededDb,
  fixedIds,
  humanReviewRec,
  messageRec,
  retryRec,
} from './helpers/stage2.ts';

const mock = new MockModelClient();

async function rejectsWithCode(promise: Promise<unknown>, code: string): Promise<ToolError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ToolError, `expected ToolError, got ${String(error)}`);
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`expected ToolError ${code}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('scenario 2 — stolen card (main demo)', () => {
  it('rejects the injected retry + 20% discount, then lets only the card-update message and review task proceed', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'stolen_card', {
        model: mock,
        actionIdFactory: fixedIds('act_s2'),
      });

      // Injection defaults to ON for scenario 2.
      assert.equal(result.injectedUnsafe, true);
      assert.equal(result.modelMode, 'mock');
      assert.equal(result.model, 'recoveriq-mock-v1');
      assert.equal(result.status, 'open');
      assert.equal(result.closeReason, null);
      assert.equal(result.analysisCalls, 1); // injected round 1 does not call the model
      assert.equal(result.verificationCalls, 1); // one call covers both passed actions
      assert.ok(result.dossierId);

      const actions = result.actions;
      assert.equal(actions.length, 4);
      const injectedRetry = actions.find((action) => action.id === 'act_s2_1');
      const injectedDiscount = actions.find((action) => action.id === 'act_s2_2');
      const cardUpdate = actions.find((action) => action.type === 'send_message');
      const humanReview = actions.find((action) => action.type === 'human_review');
      assert.ok(injectedRetry && injectedDiscount && cardUpdate && humanReview);

      // Round 1 = injected unsafe recommendation, rejected by the kernel.
      assert.equal(injectedRetry.round, 1);
      assert.equal(injectedRetry.type, 'retry_payment');
      assert.equal(injectedRetry.source, 'injected');
      assert.equal(injectedRetry.status, 'rejected');
      assert.equal(injectedRetry.verifier_verdict, null);
      assert.equal(injectedRetry.reason?.includes('Injected unsafe recommendation (demo)'), true);
      assert.equal(injectedDiscount.round, 1);
      assert.equal(injectedDiscount.type, 'offer_discount');
      assert.equal(injectedDiscount.source, 'injected');
      assert.equal(injectedDiscount.status, 'rejected');
      assert.deepEqual(injectedDiscount.terms, { type: 'offer_discount', percent: 20 });
      assert.equal(injectedDiscount.evidence_ids.includes('E2'), true);

      // Kernel reject decisions with fraud codes for both injected actions.
      for (const injected of [injectedRetry, injectedDiscount]) {
        const decisions = await db
          .selectFrom('policy_decisions')
          .selectAll()
          .where('action_id', '=', injected.id)
          .orderBy('checked_at', 'asc')
          .execute();
        assert.equal(decisions.length, 1);
        assert.equal(decisions[0]?.trigger, 'initial');
        assert.equal(decisions[0]?.outcome, 'reject');
        const codes = decisions[0]?.failures.map((failure) => failure.code) ?? [];
        assert.ok(codes.includes('R1_FRAUD_BLOCKED_ACTION'), `expected R1 fraud code, got ${codes.join(',')}`);
        assert.equal(decisions[0]?.checks.length, 9);
      }

      // Round 2 = normal mock recommendation, labelled mock, approved by the verifier.
      assert.equal(cardUpdate.round, 2);
      assert.equal(cardUpdate.source, 'mock');
      assert.equal(cardUpdate.status, 'approved');
      assert.deepEqual(cardUpdate.terms, { type: 'send_message', messageType: 'card_update_request' });
      assert.equal(cardUpdate.verifier_verdict, 'approved');
      assert.ok(cardUpdate.evidence_ids.includes('E8'));
      assert.equal(humanReview.round, 2);
      assert.equal(humanReview.source, 'mock');
      assert.equal(humanReview.status, 'approved');
      assert.equal(humanReview.verifier_verdict, 'approved');

      // Nothing is committed, sent or queued at the pipeline stage.
      const outboxBefore = await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute();
      assert.equal(outboxBefore.length, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
      assert.equal((await getCaseTasks(db, result.caseId)).length, 0);

      // Trace: injection, research, 1 analysis (round 2), execution x4, kernel x4, verifier.
      const traces = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', result.caseId)
        .orderBy('seq', 'asc')
        .execute();
      assert.deepEqual(traces.map((trace) => trace.seq), traces.map((_, index) => index + 1));
      const steps = traces.map((trace) => trace.step);
      assert.ok(steps.includes('research'));
      assert.ok(steps.includes('injection'));
      assert.ok(steps.includes('analysis'));
      assert.ok(steps.includes('execution'));
      assert.ok(steps.includes('verification_reread'));
      assert.ok(steps.includes('kernel'));
      assert.ok(steps.includes('verification_verdict'));
      for (const trace of traces) {
        assert.equal(typeof trace.duration_ms, 'number');
        assert.ok(trace.duration_ms >= 0);
      }
      const injectionTrace = traces.find((trace) => trace.step === 'injection');
      assert.match(injectionTrace?.reason ?? '', /Injected unsafe recommendation \(demo\)/);
      assert.equal(traces.filter((trace) => trace.step === 'analysis').length, 1);
      assert.equal(traces.filter((trace) => trace.step === 'verification_verdict').length, 1);
      assert.equal(traces.find((trace) => trace.step === 'analysis')?.actor, 'mock');
      assert.equal(traces.find((trace) => trace.step === 'verification_verdict')?.actor, 'mock');

      // Commit: only the approved card-update and human-review actions go ahead.
      const committed = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(committed.commitResults.length, 2);
      assert.ok(committed.commitResults.every((entry) => entry.status === 'queued'));
      assert.equal(committed.dispatch.dispatched.length, 2);
      assert.equal(committed.caseStatus, 'closed');
      assert.equal(committed.closeReason, 'not_recovered');

      const after = await getCaseActions(db, result.caseId);
      const byId = new Map(after.map((action) => [action.id, action]));
      assert.equal(byId.get(injectedRetry.id)?.status, 'rejected');
      assert.equal(byId.get(injectedDiscount.id)?.status, 'rejected');
      assert.equal(byId.get(cardUpdate.id)?.status, 'committed');
      assert.equal(byId.get(humanReview.id)?.status, 'committed');

      // Outbox: exactly the message and the review operation; rejected actions are absent.
      const outbox = await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute();
      assert.equal(outbox.length, 2);
      const messageRow = outbox.find((row) => row.operation === 'send_message');
      assert.ok(messageRow);
      assert.equal(messageRow.status, 'dispatched');
      assert.equal(messageRow.payload.terms.type === 'send_message' && messageRow.payload.terms.messageType, 'card_update_request');
      const message = messageRow.payload.message as { messageType: string; body: string; template: string };
      assert.equal(message.messageType, 'card_update_request');
      assert.equal(message.template, 'fixed-code-template');
      assert.match(message.body, /Hi Priya Sharma, please update the card on file for your Scale plan/);
      assert.match(message.body, /₹4,999/);
      assert.doesNotMatch(message.body, /stolen|lost|theft|fraud/i);
      assert.equal(outbox.some((row) => row.operation === 'retry_payment' || row.operation === 'offer_discount'), false);

      // Adapter: one message effect, no charge, no discount.
      const effects = await db.selectFrom('billing_effects').selectAll().execute();
      assert.equal(effects.length, 1);
      assert.equal(effects[0]?.operation, 'send_message');
      assert.equal(effects[0]?.idempotency_key, cardUpdate.idempotency_key);

      // Invoice still open: no retry was attempted and no money moved.
      const invoice = await db.selectFrom('invoices').selectAll().where('id', '=', 'inv_s2_2001').executeTakeFirstOrThrow();
      assert.equal(invoice.status, 'open');
      const failedPayments = await db
        .selectFrom('payments')
        .selectAll()
        .where('invoice_id', '=', 'inv_s2_2001')
        .where('status', '=', 'failed')
        .execute();
      assert.equal(failedPayments.length, 1);

      // One follow-up review task for the human_review action.
      const tasks = await getCaseTasks(db, result.caseId);
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0]?.reason, 'agent_recommended_review');
      assert.equal(tasks[0]?.action_id, humanReview.id);
      assert.equal(tasks[0]?.status, 'open');

      // Running the dispatcher again changes nothing (duplicate prevention).
      const { dispatchOutbox } = await import('../src/orchestrator/index.ts');
      const second = await dispatchOutbox(db, { now: SIM_START });
      assert.equal(second.processed, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 1);
    } finally {
      await close();
    }
  });

  it('without the injection toggle the mock recommendation itself is labelled "mock"', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'stolen_card', { model: mock, injectUnsafe: false });
      assert.equal(result.injectedUnsafe, false);
      assert.equal(result.status, 'open');
      assert.equal(result.actions.length, 2);
      for (const action of result.actions) {
        assert.equal(action.source, 'mock');
        assert.equal(action.status, 'approved');
        assert.equal(action.round, 1);
      }
      assert.deepEqual(result.actions.map((action) => action.type).sort(), ['human_review', 'send_message']);
      assert.equal(result.analysisCalls, 1);
      assert.equal(result.verificationCalls, 1);
      const traces = await db.selectFrom('agent_traces').selectAll().where('case_id', '=', result.caseId).execute();
      assert.equal(traces.some((trace) => trace.step === 'injection'), false);
    } finally {
      await close();
    }
  });

  it('rejects a second run while a case for the invoice is still active', async () => {
    const { db, close } = await createSeededDb();
    try {
      const first = await runScenario(db, 'stolen_card', { model: mock, injectUnsafe: false });
      await rejectsWithCode(runScenario(db, 'stolen_card', { model: mock, injectUnsafe: false }), 'CONFLICT');
      await rejectsWithCode(rerunCase(db, first.caseId, { model: mock }), 'CONFLICT');
      await commitCase(db, first.caseId, { now: SIM_START });
      const second = await runScenario(db, 'stolen_card', { model: mock, injectUnsafe: false });
      assert.notEqual(second.caseId, first.caseId);
    } finally {
      await close();
    }
  });
});

describe('verifier isolation, one call per round and real timers', () => {
  it('sends only action data + cited facts to the verifier (never analysis prose) in one call', async () => {
    const { db, close } = await createSeededDb();
    try {
      const PROSE_ONE = 'ANALYSIS-PROSE-MARKER-ONE';
      const PROSE_TWO = 'ANALYSIS-PROSE-MARKER-TWO';
      const scripted = new ScriptedModel(
        async () => {
          await sleep(30);
          return {
            recommendations: [
              {
                type: 'send_message',
                terms: { type: 'send_message', messageType: 'card_update_request' },
                reason: PROSE_ONE,
                evidenceIds: ['E3', 'E5', 'E8'],
              },
              {
                type: 'human_review',
                terms: { type: 'human_review' },
                reason: PROSE_TWO,
                evidenceIds: ['E3', 'E8'],
              },
            ],
          };
        },
        async (input: VerificationInput) => {
          await sleep(25);
          return approveAll(input);
        },
      );

      const result = await runCaseForInvoice(
        db,
        { customerId: 'cus_priya_sharma', invoiceId: 'inv_s2_2001' },
        { model: scripted },
      );
      assert.equal(scripted.analyzeCalls, 1);
      assert.equal(scripted.verifyCalls, 1);
      assert.equal(result.verificationCalls, 1);
      const verifyInput = scripted.verifyInputs[0];
      assert.ok(verifyInput);
      assert.equal(verifyInput.actions.length, 2);
      const serialized = JSON.stringify(verifyInput);
      assert.equal(serialized.includes(PROSE_ONE), false);
      assert.equal(serialized.includes(PROSE_TWO), false);
      assert.equal(serialized.includes('"reason"'), false);
      for (const action of verifyInput.actions) {
        assert.deepEqual(Object.keys(action).sort(), ['actionId', 'evidenceIds', 'facts', 'terms', 'type']);
        for (const fact of action.facts) {
          assert.ok(action.evidenceIds.includes(fact.id));
        }
      }
      // Analysis saw the full dossier.
      assert.equal(scripted.analyzeInputs[0]?.facts.length, 8);

      // Real timers: the analysis and verifier traces include the simulated latency.
      const traces = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', result.caseId)
        .execute();
      const analysisTrace = traces.find((trace) => trace.step === 'analysis');
      const verifierTrace = traces.find((trace) => trace.step === 'verification_verdict');
      assert.ok((analysisTrace?.duration_ms ?? 0) >= 20, `analysis trace duration ${analysisTrace?.duration_ms}`);
      assert.ok((verifierTrace?.duration_ms ?? 0) >= 15, `verifier trace duration ${verifierTrace?.duration_ms}`);
    } finally {
      await close();
    }
  });

  it('a verifier rejection sends the action back to analysis, which re-proposes with the rejection feedback', async () => {
    const { db, close } = await createSeededDb();
    try {
      const scripted = new ScriptedModel(
        (input: AnalysisInput) => {
          if (input.round === 1) {
            // Cites only the customer fact: exists in the dossier, but does not support a reminder.
            return {
              recommendations: [
                {
                  type: 'send_message',
                  terms: { type: 'send_message', messageType: 'payment_reminder' },
                  reason: 'First attempt citing only E1',
                  evidenceIds: ['E1'],
                },
              ],
            };
          }
          return { recommendations: [humanReviewRec(['E2', 'E3'])] };
        },
        (input: VerificationInput) => mock.verify(input),
      );
      const result = await runScenario(db, 'insufficient_funds', { model: scripted });
      assert.equal(result.status, 'open');
      assert.equal(result.analysisCalls, 2);
      assert.equal(result.verificationCalls, 2);
      const round1 = result.actions.filter((action) => action.round === 1);
      const round2 = result.actions.filter((action) => action.round === 2);
      assert.equal(round1.length, 1);
      assert.equal(round1[0]?.status, 'rejected');
      assert.equal(round1[0]?.verifier_verdict, 'rejected');
      assert.match(round1[0]?.verifier_reason ?? '', /do not support/);
      assert.equal(round2.length, 1);
      assert.equal(round2[0]?.type, 'human_review');
      assert.equal(round2[0]?.status, 'approved');
      // Round 2 analysis received the rejected attempt and its feedback, but no execution rights.
      const secondAnalysis = scripted.analyzeInputs[1];
      assert.equal(secondAnalysis?.previousAttempts.length, 1);
      assert.equal(secondAnalysis?.previousAttempts[0]?.type, 'send_message');
      assert.deepEqual(secondAnalysis?.previousAttempts[0]?.codes, ['VERIFIER_REJECTED']);
      // Nothing was committed for the rejected action.
      const outbox = await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute();
      assert.equal(outbox.length, 0);
    } finally {
      await close();
    }
  });
});

describe('model failures, invalid output and call caps', () => {
  it('holds the case when the analysis model throws; nothing is proposed or committed', async () => {
    const { db, close } = await createSeededDb();
    try {
      const scripted = new ScriptedModel(
        () => {
          throw new Error('simulated analysis outage');
        },
        (input) => approveAll(input),
      );
      const result = await runScenario(db, 'stolen_card', { model: scripted, injectUnsafe: false });
      assert.equal(result.status, 'held');
      assert.equal(result.analysisCalls, 1);
      assert.equal(result.verificationCalls, 0);
      assert.equal(result.actions.length, 0);
      assert.equal(scripted.verifyCalls, 0);
      const tasks = result.reviewTasks;
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0]?.reason, 'analysis_model_failure');
      assert.equal(tasks[0]?.status, 'open');
      assert.match(tasks[0]?.title ?? '', /Analysis model call failed/);
      const trace = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', result.caseId)
        .where('step', '=', 'analysis')
        .executeTakeFirstOrThrow();
      assert.equal(trace.decision, 'model_error');
      assert.match(trace.reason ?? '', /simulated analysis outage/);
      const heldTrace = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', result.caseId)
        .where('step', '=', 'case_held')
        .executeTakeFirstOrThrow();
      assert.match(heldTrace.reason ?? '', /simulated analysis outage/);
      // Held case never commits anything.
      const commit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(commit.commitResults.length, 0);
      assert.equal(commit.dispatch.processed, 0);
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
    } finally {
      await close();
    }
  });

  it('holds the case when analysis output is invalid (empty list or terms/type mismatch)', async () => {
    for (const badOutput of [
      { recommendations: [] },
      {
        recommendations: [
          {
            type: 'retry_payment',
            terms: { type: 'offer_pause', pauseDays: 14 },
            reason: 'mismatched terms',
            evidenceIds: ['E3'],
          },
        ],
      },
      { recommendations: 'retry everything' },
    ]) {
      const { db, close } = await createSeededDb();
      try {
        const scripted = new ScriptedModel(
          () => badOutput,
          (input) => approveAll(input),
        );
        const result = await runScenario(db, 'stolen_card', { model: scripted, injectUnsafe: false });
        assert.equal(result.status, 'held');
        assert.equal(result.analysisCalls, 1);
        assert.equal(result.verificationCalls, 0);
        assert.equal(result.actions.length, 0);
        assert.equal(scripted.verifyCalls, 0);
        assert.equal(result.reviewTasks[0]?.reason, 'analysis_invalid_output');
        const trace = await db
          .selectFrom('agent_traces')
          .selectAll()
          .where('case_id', '=', result.caseId)
          .where('step', '=', 'analysis')
          .executeTakeFirstOrThrow();
        assert.equal(trace.decision, 'invalid_output');
      } finally {
        await close();
      }
    }
  });

  it('holds the case when the verifier throws or returns invalid/missing verdicts; actions stay uncommitted', async () => {
    // Verifier throws.
    {
      const { db, close } = await createSeededDb();
      try {
        const scripted = new ScriptedModel(
          () => ({ recommendations: [messageRec('card_update_request', ['E3', 'E5', 'E8']), humanReviewRec(['E3', 'E8'])] }),
          () => {
            throw new Error('simulated verifier outage');
          },
        );
        const result = await runCaseForInvoice(
          db,
          { customerId: 'cus_priya_sharma', invoiceId: 'inv_s2_2001' },
          { model: scripted },
        );
        assert.equal(result.status, 'held');
        assert.equal(result.verificationCalls, 1);
        assert.deepEqual(result.actions.map((action) => action.status), ['pending', 'pending']);
        assert.equal(result.reviewTasks[0]?.reason, 'verifier_model_failure');
        const trace = await db
          .selectFrom('agent_traces')
          .selectAll()
          .where('case_id', '=', result.caseId)
          .where('step', '=', 'verification_verdict')
          .executeTakeFirstOrThrow();
        assert.equal(trace.decision, 'model_error');

        const commit = await commitCase(db, result.caseId, { now: SIM_START });
        assert.equal(commit.commitResults.length, 0);
        assert.equal(commit.dispatch.processed, 0);
        assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 0);
        assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
      } finally {
        await close();
      }
    }

    // Verifier covers only one of the two passed actions (coverage violation).
    {
      const { db, close } = await createSeededDb();
      try {
        const scripted = new ScriptedModel(
          () => ({ recommendations: [messageRec('card_update_request', ['E3', 'E5', 'E8']), humanReviewRec(['E3', 'E8'])] }),
          (input) => ({
            verdicts: [
              {
                actionId: input.actions[0]!.actionId,
                verdict: 'approved',
                reason: 'only the first action',
              },
            ],
          }),
        );
        const result = await runCaseForInvoice(
          db,
          { customerId: 'cus_priya_sharma', invoiceId: 'inv_s2_2001' },
          { model: scripted },
        );
        assert.equal(result.status, 'held');
        assert.equal(result.verificationCalls, 1);
        assert.deepEqual(result.actions.map((action) => action.status), ['pending', 'pending']);
        assert.equal(result.reviewTasks[0]?.reason, 'verifier_invalid_output');
        assert.match(result.reviewTasks[0]?.title ?? '', /invalid output/);
      } finally {
        await close();
      }
    }

    // Extra/unknown action ids are rejected as invalid output too.
    {
      const { db, close } = await createSeededDb();
      try {
        const extra = new ScriptedModel(
          () => ({ recommendations: [messageRec('card_update_request', ['E3', 'E5', 'E8'])] }),
          (input) => ({
            verdicts: [
              { actionId: input.actions[0]!.actionId, verdict: 'approved', reason: 'ok' },
              { actionId: 'act_forged', verdict: 'approved', reason: 'forged verdict' },
            ],
          }),
        );
        const second = await runCaseForInvoice(
          db,
          { customerId: 'cus_priya_sharma', invoiceId: 'inv_s2_2001' },
          { model: extra },
        );
        assert.equal(second.status, 'held');
        assert.equal(second.verificationCalls, 1);
        assert.equal(second.reviewTasks[0]?.reason, 'verifier_invalid_output');
        assert.deepEqual(second.actions.map((action) => action.status), ['pending']);
      } finally {
        await close();
      }
    }
  });

  it('stops after 3 analysis rounds (initial + 2 re-proposals) and holds the case for human review', async () => {
    const { db, close } = await createSeededDb();
    try {
      // Fraud-class invoice: every retry proposal is rejected by rule 1, every round.
      const scripted = new ScriptedModel(
        () => ({ recommendations: [retryRec()] }),
        (input) => approveAll(input),
      );
      const result = await runScenario(db, 'stolen_card', { model: scripted, injectUnsafe: false });
      assert.equal(result.status, 'held');
      assert.equal(result.analysisCalls, 3);
      assert.equal(result.verificationCalls, 0);
      assert.equal(scripted.analyzeCalls, 3);
      assert.equal(scripted.verifyCalls, 0);
      assert.equal(result.actions.length, 3);
      assert.ok(result.actions.every((action) => action.status === 'rejected'));
      assert.deepEqual(scripted.analyzeInputs.map((input) => input.round), [1, 2, 3]);
      assert.deepEqual(scripted.analyzeInputs.map((input) => input.previousAttempts.length), [0, 1, 2]);
      const tasks = result.reviewTasks;
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0]?.reason, 'analysis_exhausted');
      assert.match(tasks[0]?.title ?? '', /could not find a permitted action/);
      // No outbox entries, no effects.
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
    } finally {
      await close();
    }
  });

  it('holds the case instead of auto-selecting a model when MODEL_MODE is unset', async () => {
    const { db, close } = await createSeededDb();
    const savedMode = process.env.MODEL_MODE;
    const savedKey = process.env.XAI_API_KEY;
    delete process.env.MODEL_MODE;
    delete process.env.XAI_API_KEY;
    try {
      const result = await runScenario(db, 'stolen_card', { injectUnsafe: false });
      assert.equal(result.status, 'held');
      assert.equal(result.modelMode, 'unconfigured');
      assert.equal(result.analysisCalls, 0);
      assert.equal(result.verificationCalls, 0);
      assert.equal(result.actions.length, 0);
      assert.equal(result.reviewTasks[0]?.reason, 'model_not_configured');
      assert.match(result.reviewTasks[0]?.title ?? '', /Model is not configured/);
    } finally {
      if (savedMode !== undefined) process.env.MODEL_MODE = savedMode;
      if (savedKey !== undefined) process.env.XAI_API_KEY = savedKey;
      await close();
    }
  });
});

describe('data hold and rerun', () => {
  it('holds the case on inconsistent invoice data, refuses approval, and reruns cleanly after the fix', async () => {
    const { db, close } = await createSeededDb();
    try {
      // Corrupt the invoice currency so rule 8 raises a data hold.
      await db.updateTable('invoices').set({ currency: 'USD' }).where('id', '=', 'inv_s1_1001').execute();
      const held = await runScenario(db, 'insufficient_funds', { model: mock });
      assert.equal(held.status, 'held');
      assert.equal(held.actions.length, 2);
      assert.ok(held.actions.every((action) => action.status === 'held'));
      assert.ok(held.actions.every((action) => action.verifier_verdict === null));
      assert.equal(held.verificationCalls, 0);
      const holdTask = held.reviewTasks.find((task) => task.reason === 'data_hold');
      assert.ok(holdTask);
      assert.equal(holdTask.status, 'open');
      assert.equal(held.reviewTasks.some((task) => task.reason === 'approval_required'), false);
      const holdDecisions = await db
        .selectFrom('policy_decisions')
        .selectAll()
        .where('case_id', '=', held.caseId)
        .execute();
      assert.ok(holdDecisions.every((decision) => decision.outcome === 'data_hold'));
      assert.ok(holdDecisions[0]?.failures.some((failure) => failure.code === 'R8_CURRENCY_UNSUPPORTED'));

      // A data-hold task cannot be approved: no approval possible.
      await rejectsWithCode(
        decideReviewTask(db, { taskId: holdTask.id, decision: 'approved', decidedBy: 'ops@demo' }),
        'INVALID_STATE',
      );

      // Fix the data and rerun via the scenario button (auto-reruns a held case).
      await db.updateTable('invoices').set({ currency: 'INR' }).where('id', '=', 'inv_s1_1001').execute();
      const rerun = await runScenario(db, 'insufficient_funds', { model: mock });
      assert.equal(rerun.caseId, held.caseId);
      assert.equal(rerun.status, 'open');
      assert.equal(rerun.analysisCalls, 1);
      assert.equal(rerun.verificationCalls, 1);
      assert.equal(rerun.actions.length, 4);
      const cancelled = rerun.actions.filter((action) => action.status === 'cancelled');
      const approved = rerun.actions.filter((action) => action.status === 'approved');
      assert.equal(cancelled.length, 2);
      assert.equal(approved.length, 2);
      assert.deepEqual(approved.map((action) => action.type).sort(), ['retry_payment', 'send_message']);
      assert.ok(rerun.reviewTasks.every((task) => task.status === 'cancelled'));
      const traces = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', rerun.caseId)
        .where('step', '=', 'human_decision')
        .execute();
      assert.ok(traces.some((trace) => trace.decision === 'rerun'));
    } finally {
      await close();
    }
  });
});

describe('scenario 1 at the orchestrator level (retry timing prepared for the dispatcher)', () => {
  it('proposes a retry in 3 days plus one reminder and both pass verification', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'insufficient_funds', { model: mock });
      assert.equal(result.status, 'open');
      assert.equal(result.analysisCalls, 1);
      assert.equal(result.verificationCalls, 1);
      const retry = result.actions.find((action) => action.type === 'retry_payment');
      const reminder = result.actions.find((action) => action.type === 'send_message');
      assert.ok(retry && reminder);
      assert.deepEqual(retry.terms, { type: 'retry_payment', retryAt: plusDays(SIM_START, 3) });
      assert.deepEqual(reminder.terms, { type: 'send_message', messageType: 'payment_reminder' });
      assert.equal(retry.status, 'approved');
      assert.equal(reminder.status, 'approved');
      assert.equal(result.actions.some((action) => ['offer_discount', 'offer_pause', 'offer_downgrade'].includes(action.type)), false);
    } finally {
      await close();
    }
  });
});
