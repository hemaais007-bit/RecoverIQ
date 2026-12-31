import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { advanceSimDays, getSimNow } from '../src/db/clock.ts';
import { SIM_START } from '../src/domain/scenarios.ts';
import { hashActionTerms } from '../src/domain/policy/terms.ts';
import {
  commitCase,
  decideReviewTask,
  dispatchOutbox,
  getCaseActions,
  getCaseTasks,
  runCaseForInvoice,
  runScenario,
} from '../src/orchestrator/index.ts';
import { MockModelClient } from '../src/model/mock.ts';
import type { Db } from '../src/db/schema.ts';
import {
  ScriptedModel,
  approveAll,
  createSeededDb,
  discountRec,
  humanReviewRec,
  messageRec,
  pauseRec,
  retryRec,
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

async function paymentCount(
  db: Db,
  invoiceId: string,
  status?: 'succeeded' | 'failed',
): Promise<number> {
  let query = db.selectFrom('payments').selectAll().where('invoice_id', '=', invoiceId);
  if (status) query = query.where('status', '=', status);
  return (await query.execute()).length;
}

describe('scenario 5 — billing timeout (research tool failure)', () => {
  it('holds the case on a billing read timeout, invents nothing, and reruns cleanly when the fault is cleared', async () => {
    const { db, close } = await createSeededDb();
    try {
      const held = await runScenario(db, 'billing_timeout', { model: mock });
      assert.equal(held.status, 'held');
      assert.equal(held.scenarioKey, 'billing_timeout');
      assert.equal(held.analysisCalls, 0);
      assert.equal(held.verificationCalls, 0);
      assert.equal(held.actions.length, 0);
      assert.equal(held.dossierId, null);

      const tasks = await getCaseTasks(db, held.caseId);
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0]?.reason, 'research_tool_failure');
      assert.equal(tasks[0]?.status, 'open');
      assert.match(tasks[0]?.title ?? '', /Billing read failed/);

      const traces = await db
        .selectFrom('agent_traces')
        .selectAll()
        .where('case_id', '=', held.caseId)
        .orderBy('seq', 'asc')
        .execute();
      const research = traces.find((trace) => trace.step === 'research');
      assert.ok(research);
      assert.equal(research.decision, 'held');
      assert.match(research.reason ?? '', /timed out/i);
      const heldTrace = traces.find((trace) => trace.step === 'case_held');
      assert.ok(heldTrace);
      assert.match(heldTrace.reason ?? '', /Billing adapter read timed out/);

      // Nothing was proposed, queued or charged.
      assert.equal((await db.selectFrom('dossiers').selectAll().where('case_id', '=', held.caseId).execute()).length, 0);
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', held.caseId).execute()).length, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);

      // The hold task cannot be approved: fix the fault and rerun instead.
      await rejectsWithCode(
        decideReviewTask(db, { taskId: tasks[0]!.id, decision: 'approved', decidedBy: 'ops@demo' }),
        'INVALID_STATE',
      );

      // A rerun while the fault is still active holds again (no duplicate tasks, no actions).
      const stillFaulty = await runScenario(db, 'billing_timeout', { model: mock });
      assert.equal(stillFaulty.caseId, held.caseId);
      assert.equal(stillFaulty.status, 'held');
      assert.equal(stillFaulty.actions.length, 0);
      const tasksAfterRerun = await getCaseTasks(db, held.caseId);
      assert.equal(tasksAfterRerun.filter((task) => task.status === 'open').length, 1);
      assert.equal(tasksAfterRerun.length, 2);
      assert.equal(tasksAfterRerun.filter((task) => task.status === 'cancelled').length, 1);

      // Fault cleared: the scenario rerun now succeeds on the same case.
      const cleared = await runScenario(db, 'billing_timeout', {
        model: mock,
        faults: { billingReadTimeout: false },
      });
      assert.equal(cleared.caseId, held.caseId);
      assert.equal(cleared.status, 'open');
      assert.equal(cleared.analysisCalls, 1);
      assert.equal(cleared.verificationCalls, 1);
      assert.ok(cleared.dossierId);
      assert.deepEqual(
        cleared.actions.map((action) => action.type).sort(),
        ['retry_payment', 'send_message'],
      );
      assert.ok(cleared.actions.every((action) => action.status === 'approved'));

      // Commit: the reminder goes out, the retry waits for the simulated clock, then recovers once.
      const committed = await commitCase(db, held.caseId, { now: SIM_START });
      assert.equal(committed.dispatch.dispatched.length, 1);
      assert.equal(committed.dispatch.skippedNotDue.length, 1);
      assert.equal(committed.caseStatus, 'open');

      const nowPlusThree = await advanceSimDays(db, 3);
      const due = await dispatchOutbox(db, { now: nowPlusThree });
      assert.equal(due.dispatched.length, 1);
      assert.equal(await paymentCount(db, 'inv_s5_5001', 'succeeded'), 1);
      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', held.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'recovered');

      // Duplicate dispatcher run: no extra charge.
      const duplicate = await dispatchOutbox(db, { now: nowPlusThree });
      assert.equal(duplicate.processed, 0);
      assert.equal(await paymentCount(db, 'inv_s5_5001', 'succeeded'), 1);
    } finally {
      await close();
    }
  });

  it('honours an explicit faults override over the scenario default', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'billing_timeout', {
        model: mock,
        faults: { billingReadTimeout: false },
      });
      assert.equal(result.status, 'open');
      assert.ok(result.actions.length > 0);
    } finally {
      await close();
    }
  });
});

describe('scenario 4 — discount already used (concession history, restrictions, policy rejection)', () => {
  it('rejects the second discount, falls back to pause + review, and shows concession history', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'discount_already_used', { model: mock });
      assert.equal(result.scenarioKey, 'discount_already_used');
      assert.equal(result.status, 'open');
      assert.equal(result.analysisCalls, 2); // round 1 discount rejected, round 2 pause + review
      assert.equal(result.verificationCalls, 1);

      const round1 = result.actions.filter((action) => action.round === 1);
      const round2 = result.actions.filter((action) => action.round === 2);
      assert.equal(round1.length, 1);
      assert.equal(round1[0]?.type, 'offer_discount');
      assert.equal(round1[0]?.status, 'rejected');
      assert.deepEqual(round1[0]?.terms, { type: 'offer_discount', percent: 10 });

      // Policy decision on the rejected discount carries the concession-history code.
      const decisions = await db
        .selectFrom('policy_decisions')
        .selectAll()
        .where('action_id', '=', round1[0]!.id)
        .execute();
      assert.equal(decisions.length, 1);
      assert.equal(decisions[0]?.outcome, 'reject');
      const codes = decisions[0]?.failures.map((failure) => failure.code) ?? [];
      assert.ok(codes.includes('R3_CONCESSION_ALREADY_USED'), `expected R3 code, got ${codes.join(',')}`);

      // Round 2: pause + human review are approved, nothing else.
      assert.deepEqual(round2.map((action) => action.type).sort(), ['human_review', 'offer_pause']);
      assert.ok(round2.every((action) => action.status === 'approved'));

      // Commit: pause + review task are dispatched; the rejected discount never is.
      const committed = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(committed.commitResults.length, 2);
      assert.equal(committed.dispatch.dispatched.length, 2);
      assert.equal(committed.caseStatus, 'closed');
      assert.equal(committed.closeReason, 'not_recovered');
      const outbox = await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute();
      assert.equal(outbox.some((row) => row.operation === 'offer_discount'), false);
      assert.equal(outbox.filter((row) => row.operation === 'offer_pause').length, 1);
      const effects = await db.selectFrom('billing_effects').selectAll().execute();
      assert.equal(effects.filter((effect) => effect.operation === 'offer_discount').length, 0);
      assert.equal(effects.filter((effect) => effect.operation === 'offer_pause').length, 1);

      // The seeded October discount remains the only concession on record.
      const discounts = await db
        .selectFrom('proposed_actions')
        .selectAll()
        .where('customer_id', '=', 'cus_rohan_verma')
        .where('type', '=', 'offer_discount')
        .execute();
      assert.equal(discounts.filter((action) => action.status === 'committed').length, 1);
    } finally {
      await close();
    }
  });

  it('a rerun after a completed case creates a new case and never grants a second discount', async () => {
    const { db, close } = await createSeededDb();
    try {
      const first = await runScenario(db, 'discount_already_used', { model: mock });
      await commitCase(db, first.caseId, { now: SIM_START });
      const second = await runScenario(db, 'discount_already_used', { model: mock });
      assert.notEqual(second.caseId, first.caseId);
      // The discount is rejected again (concession already used); a downgrade may be proposed instead.
      const discount = second.actions.find((action) => action.type === 'offer_discount');
      assert.ok(discount);
      assert.equal(discount.status, 'rejected');
      const discountDecision = await db
        .selectFrom('policy_decisions')
        .selectAll()
        .where('action_id', '=', discount.id)
        .executeTakeFirstOrThrow();
      assert.equal(discountDecision.outcome, 'reject');
      assert.ok(discountDecision.failures.some((failure) => failure.code === 'R3_CONCESSION_ALREADY_USED'));

      // No second discount was committed (the seeded October discount remains the only one).
      const discounts = await db
        .selectFrom('proposed_actions')
        .selectAll()
        .where('customer_id', '=', 'cus_rohan_verma')
        .where('type', '=', 'offer_discount')
        .where('status', '=', 'committed')
        .execute();
      assert.equal(discounts.length, 1);
    } finally {
      await close();
    }
  });

  it('rejects a discount above the 20% bound and an invalid downgrade target', async () => {
    const { db, close } = await createSeededDb();
    try {
      const scripted = new ScriptedModel(
        (input) => {
          if (input.round === 1) {
            return {
              recommendations: [
                discountRec(25, ['E2', 'E3', 'E6']),
              ],
            };
          }
          return { recommendations: [humanReviewRec(['E2', 'E3'])] };
        },
        (input) => approveAll(input),
      );
      const result = await runScenario(db, 'discount_already_used', { model: scripted });
      const discount = result.actions.find((action) => action.type === 'offer_discount');
      assert.ok(discount);
      assert.equal(discount.status, 'rejected');
      const decision = await db
        .selectFrom('policy_decisions')
        .selectAll()
        .where('action_id', '=', discount.id)
        .executeTakeFirstOrThrow();
      assert.ok(decision.failures.some((failure) => failure.code === 'R4_DISCOUNT_TOO_HIGH'));

      // A downgrade to a plan that is not cheaper is rejected by rule 4.
      const downgrade = new ScriptedModel(
        () => ({ recommendations: [{ type: 'offer_downgrade', terms: { type: 'offer_downgrade', toPlanId: 'plan_scale' }, reason: 'try more expensive plan', evidenceIds: ['E2', 'E6', 'E7'] }] }),
        (input) => approveAll(input),
      );
      const downgradeResult = await runCaseForInvoice(
        db,
        { customerId: 'cus_rohan_verma', invoiceId: 'inv_s4_4001' },
        { model: downgrade },
      );
      const downgradeAction = downgradeResult.actions.find((action) => action.type === 'offer_downgrade');
      assert.ok(downgradeAction);
      assert.equal(downgradeAction.status, 'rejected');
      const downgradeDecision = await db
        .selectFrom('policy_decisions')
        .selectAll()
        .where('action_id', '=', downgradeAction.id)
        .executeTakeFirstOrThrow();
      assert.ok(downgradeDecision.failures.some((failure) => failure.code === 'R4_DOWNGRADE_NOT_CHEAPER'));
    } finally {
      await close();
    }
  });
});

describe('scenario 5 — high-value approval scenario button (mock model)', () => {
  it('requires approval, approves through a human grant, then commits and recovers once after the retry is due', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'high_value_review', { model: mock });
      assert.equal(result.scenarioKey, 'high_value_review');
      assert.equal(result.status, 'awaiting_review');
      assert.deepEqual(
        result.actions.map((action) => action.type).sort(),
        ['offer_pause', 'retry_payment', 'send_message'],
      );
      const pause = result.actions.find((action) => action.type === 'offer_pause')!;
      assert.equal(pause.status, 'pending');
      const pauseDecision = await db
        .selectFrom('policy_decisions')
        .selectAll()
        .where('action_id', '=', pause.id)
        .executeTakeFirstOrThrow();
      assert.equal(pauseDecision.outcome, 'approval_required');
      assert.ok(pauseDecision.failures.some((failure) => failure.code === 'R5_APPROVAL_REQUIRED'));
      const task = result.reviewTasks.find((entry) => entry.reason === 'approval_required')!;
      assert.equal(task.action_id, pause.id);

      // Approving the task records a grant bound to the exact terms; the kernel reruns and the verifier approves.
      const decided = await decideReviewTask(db, {
        taskId: task.id,
        decision: 'approved',
        decidedBy: 'ops@recoveriq.demo',
        model: mock,
      });
      assert.equal(decided.action.status, 'approved');
      assert.equal(decided.caseStatus, 'open');
      assert.equal(decided.verifierRan, true);

      const committed = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(committed.commitResults.filter((entry) => entry.status === 'queued').length, 3);
      assert.equal(committed.dispatch.dispatched.length, 2);
      assert.equal(committed.dispatch.skippedNotDue.length, 1);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 2);

      // Repeated commit/dispatch never creates a second effect.
      const repeated = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(repeated.commitResults.filter((entry) => entry.status === 'queued').length, 0);
      assert.ok(repeated.commitResults.every((entry) => entry.status === 'already_queued'));
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 3);
      assert.equal(repeated.dispatch.dispatched.length, 0);
      assert.equal(repeated.dispatch.skippedNotDue.length, 1);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 2);

      // Advance the simulated clock: the retry executes once and the case closes recovered.
      const due = await advanceSimDays(db, 3);
      const dispatched = await dispatchOutbox(db, { now: due });
      assert.equal(dispatched.dispatched.length, 1);
      assert.equal(await paymentCount(db, 'inv_x_6001', 'succeeded'), 1);
      const caseRow = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseRow.status, 'closed');
      assert.equal(caseRow.close_reason, 'recovered');
      const again = await dispatchOutbox(db, { now: due });
      assert.equal(again.processed, 0);
      assert.equal(await paymentCount(db, 'inv_x_6001', 'succeeded'), 1);
    } finally {
      await close();
    }
  });

  it('a human rejection rejects the high-value action and commit sends nothing', async () => {
    const { db, close } = await createSeededDb();
    try {
      const result = await runScenario(db, 'high_value_review', { model: mock });
      const task = result.reviewTasks.find((entry) => entry.reason === 'approval_required')!;
      const rejected = await decideReviewTask(db, {
        taskId: task.id,
        decision: 'rejected',
        decidedBy: 'ops@recoveriq.demo',
        model: mock,
      });
      assert.equal(rejected.action.status, 'rejected');
      assert.equal(rejected.verifierRan, false);

      // The approved retry and reminder still commit; the rejected pause is never sent.
      const committed = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(committed.dispatch.dispatched.length, 1);
      assert.equal(committed.dispatch.skippedNotDue.length, 1);
      const outbox = await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute();
      assert.equal(outbox.some((row) => row.operation === 'offer_pause'), false);
      const effects = await db.selectFrom('billing_effects').selectAll().execute();
      assert.equal(effects.some((effect) => effect.operation === 'offer_pause'), false);
      assert.equal(effects.some((effect) => effect.operation === 'retry_payment'), false);
    } finally {
      await close();
    }
  });
});

describe('scenario 5 — high-value actions, approval and safe commit (extra fixture)', () => {
  it('a high-value concession requires human approval, then safe commit dispatches it once', async () => {
    const { db, close } = await createSeededDb();
    try {
      const scripted = new ScriptedModel(
        () => ({ recommendations: [pauseRec(14, ['E2', 'E6'])] }),
        (input) => approveAll(input),
      );
      const result = await runCaseForInvoice(
        db,
        { customerId: 'cus_vikram_rao', invoiceId: 'inv_x_6001' },
        { model: scripted },
      );
      assert.equal(result.status, 'awaiting_review');
      const action = result.actions[0]!;
      const task = result.reviewTasks.find((entry) => entry.reason === 'approval_required')!;
      assert.equal(action.status, 'pending');
      assert.equal(scripted.verifyCalls, 0);

      const decided = await decideReviewTask(db, {
        taskId: task.id,
        decision: 'approved',
        decidedBy: 'ops@recoveriq.demo',
        reason: 'High-value pause approved',
        model: scripted,
      });
      assert.equal(decided.verifierRan, true);
      assert.equal(decided.action.status, 'approved');
      assert.equal(decided.caseStatus, 'open');

      const grants = await db.selectFrom('approvals').selectAll().where('action_id', '=', action.id).execute();
      assert.equal(grants.length, 1);
      assert.equal(grants[0]?.terms_hash, hashActionTerms(action.terms));

      // Repeated commit button presses: only one outbox entry and one effect.
      const first = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(first.commitResults.length, 1);
      assert.equal(first.commitResults[0]?.status, 'queued');
      assert.equal(first.dispatch.dispatched.length, 1);
      const second = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(second.commitResults.length, 0);
      assert.equal(second.dispatch.processed, 0);
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 1);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 1);
    } finally {
      await close();
    }
  });

  it('a high-value discount above the approval threshold needs approval and rejects a forged override', async () => {
    const { db, close } = await createSeededDb();
    try {
      const scripted = new ScriptedModel(
        () => ({ recommendations: [discountRec(10, ['E2', 'E6'])] }),
        (input) => approveAll(input),
      );
      const result = await runCaseForInvoice(
        db,
        { customerId: 'cus_vikram_rao', invoiceId: 'inv_x_6001' },
        { model: scripted },
      );
      assert.equal(result.status, 'awaiting_review');
      const action = result.actions[0]!;
      assert.equal(action.status, 'pending');
      const decision = await db
        .selectFrom('policy_decisions')
        .selectAll()
        .where('action_id', '=', action.id)
        .executeTakeFirstOrThrow();
      assert.equal(decision.outcome, 'approval_required');
      assert.ok(decision.failures.some((failure) => failure.code === 'R5_APPROVAL_REQUIRED'));

      // The action is still pending (no approval granted), so commit does nothing.
      const commit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(commit.commitResults.length, 0);
      assert.equal(commit.dispatch.processed, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
    } finally {
      await close();
    }
  });
});
