import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SIM_START } from '../src/domain/scenarios.ts';
import { hashActionTerms } from '../src/domain/policy/terms.ts';
import {
  commitAction,
  commitCase,
  decideReviewTask,
  dispatchOutbox,
  getCaseActions,
  getCaseTasks,
  runCaseForInvoice,
  runScenario,
} from '../src/orchestrator/index.ts';
import { MockModelClient } from '../src/model/mock.ts';
import {
  ScriptedModel,
  createSeededDb,
  messageRec,
  pauseRec,
} from './helpers/stage2.ts';
import type { VerificationInput } from '../src/model/types.ts';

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

/** High-value (₹29,999) invoice: a pause is a concession on a >= ₹25,000 invoice -> approval required. */
async function runHighValuePause(
  db: Awaited<ReturnType<typeof createSeededDb>>['db'],
  verifyHandler: (input: VerificationInput) => unknown = (input) => mock.verify(input),
) {
  const scripted = new ScriptedModel(
    () => ({ recommendations: [pauseRec(14, ['E2', 'E6'])] }),
    verifyHandler,
  );
  const result = await runCaseForInvoice(
    db,
    { customerId: 'cus_vikram_rao', invoiceId: 'inv_x_6001' },
    { model: scripted },
  );
  const action = result.actions[0];
  assert.ok(action);
  const task = result.reviewTasks.find((entry) => entry.reason === 'approval_required');
  assert.ok(task);
  return { scripted, result, action, task };
}

describe('human approval grants — no deadlock, exact scope', () => {
  it('approval_required -> human grant -> kernel rerun passes -> verifier approves -> safe commit + dispatch', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { scripted, result, action, task } = await runHighValuePause(db);
      assert.equal(result.status, 'awaiting_review');
      assert.equal(action.status, 'pending');
      assert.equal(action.round, 1);
      assert.equal(result.verificationCalls, 0);
      assert.equal(scripted.verifyCalls, 0); // verifier does not run on approval_required
      assert.equal(result.analysisCalls, 1);
      assert.equal(task.status, 'open');
      assert.equal(task.action_id, action.id);

      const initialDecision = await db
        .selectFrom('policy_decisions')
        .selectAll()
        .where('action_id', '=', action.id)
        .executeTakeFirstOrThrow();
      assert.equal(initialDecision.outcome, 'approval_required');
      assert.ok(initialDecision.failures.some((failure) => failure.code === 'R5_APPROVAL_REQUIRED'));

      const decided = await decideReviewTask(db, {
        taskId: task.id,
        decision: 'approved',
        decidedBy: 'ops@recoveriq.demo',
        reason: 'Approved 14-day pause for high-value account',
        model: scripted,
      });
      assert.equal(decided.decision, 'approved');
      assert.equal(decided.scope, 'approval_required');
      assert.equal(decided.verifierRan, true);
      assert.equal(decided.task.status, 'approved');
      assert.equal(decided.action.status, 'approved');
      assert.equal(decided.action.verifier_verdict, 'approved');
      assert.equal(decided.caseStatus, 'open');
      assert.equal(scripted.verifyCalls, 1);

      // One grant, matched by the kernel rerun; the action itself does not count against its own limits.
      const grants = await db.selectFrom('approvals').selectAll().where('action_id', '=', action.id).execute();
      assert.equal(grants.length, 1);
      assert.equal(grants[0]?.id, decided.grantId);
      assert.equal(grants[0]?.scope, 'approval_required');
      assert.equal(grants[0]?.decision, 'approved');
      assert.equal(grants[0]?.terms_hash, hashActionTerms(action.terms));
      assert.equal(grants[0]?.idempotency_key, action.idempotency_key);
      const decisions = await db
        .selectFrom('policy_decisions')
        .selectAll()
        .where('action_id', '=', action.id)
        .execute();
      const triggers = decisions.map((decision) => `${decision.trigger}:${decision.outcome}`);
      assert.deepEqual(triggers.sort(), ['approval:pass', 'initial:approval_required']);
      const approvalDecision = decisions.find((decision) => decision.trigger === 'approval');
      assert.equal(approvalDecision?.satisfied_approval_id, decided.grantId);

      // No deadlock: exactly one approval task exists and it is resolved; no new pending task.
      const tasksAfter = await getCaseTasks(db, result.caseId);
      assert.equal(tasksAfter.length, 1);
      assert.equal(tasksAfter[0]?.status, 'approved');
      assert.equal(tasksAfter[0]?.id, task.id);

      // Deciding twice is a conflict, not a second grant.
      await rejectsWithCode(
        decideReviewTask(db, { taskId: task.id, decision: 'approved', decidedBy: 'ops@recoveriq.demo', model: scripted }),
        'CONFLICT',
      );
      assert.equal((await db.selectFrom('approvals').selectAll().where('action_id', '=', action.id).execute()).length, 1);

      // Safe commit records the grant as authorization and dispatches the pause once.
      const committed = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(committed.commitResults.length, 1);
      assert.equal(committed.commitResults[0]?.status, 'queued');
      assert.equal(committed.dispatch.dispatched.length, 1);
      assert.equal(committed.caseStatus, 'closed');
      assert.equal(committed.closeReason, 'not_recovered');

      const updatedAction = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === action.id);
      assert.equal(updatedAction?.status, 'committed');
      const outbox = await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute();
      assert.equal(outbox.length, 1);
      assert.equal(outbox[0]?.operation, 'offer_pause');
      assert.equal(outbox[0]?.status, 'dispatched');
      const authorization = outbox[0]?.payload.authorization as { approvalGrantId: string | null };
      assert.equal(authorization.approvalGrantId, decided.grantId);
      const effects = await db.selectFrom('billing_effects').selectAll().execute();
      assert.equal(effects.length, 1);
      assert.equal(effects[0]?.operation, 'offer_pause');
      assert.equal((effects[0]?.result as { pauseDays: number }).pauseDays, 14);

      // Running the dispatcher again does not repeat the effect.
      const again = await dispatchOutbox(db, { now: SIM_START });
      assert.equal(again.processed, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 1);
    } finally {
      await close();
    }
  });

  it('a human rejection rejects the action, never calls the verifier and sends nothing', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { scripted, result, action, task } = await runHighValuePause(db);
      const decided = await decideReviewTask(db, {
        taskId: task.id,
        decision: 'rejected',
        decidedBy: 'ops@recoveriq.demo',
        reason: 'Pause not appropriate',
        model: scripted,
      });
      assert.equal(decided.verifierRan, false);
      assert.equal(decided.action.status, 'rejected');
      assert.equal(decided.task.status, 'rejected');
      assert.equal(decided.caseStatus, 'closed');
      assert.equal(decided.closeReason, 'not_recovered');
      assert.equal(scripted.verifyCalls, 0);
      assert.equal(result.verificationCalls, 0);
      const grants = await db.selectFrom('approvals').selectAll().where('action_id', '=', action.id).execute();
      assert.equal(grants.length, 1);
      assert.equal(grants[0]?.decision, 'rejected');

      const commit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(commit.commitResults.length, 0);
      assert.equal(commit.dispatch.processed, 0);
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
    } finally {
      await close();
    }
  });

  it('if the verifier rejects after a human approval, the action is rejected and nothing is committed', async () => {
    const { db, close } = await createSeededDb();
    try {
      const rejectAll = new ScriptedModel(
        () => ({ recommendations: [pauseRec(14, ['E2', 'E6'])] }),
        (input) => ({
          verdicts: input.actions.map((entry) => ({
            actionId: entry.actionId,
            verdict: 'rejected' as const,
            reason: 'scripted verifier rejection',
          })),
        }),
      );
      const result = await runCaseForInvoice(
        db,
        { customerId: 'cus_vikram_rao', invoiceId: 'inv_x_6001' },
        { model: rejectAll },
      );
      const action = result.actions[0]!;
      const task = result.reviewTasks.find((entry) => entry.reason === 'approval_required')!;
      const decided = await decideReviewTask(db, {
        taskId: task.id,
        decision: 'approved',
        decidedBy: 'ops@recoveriq.demo',
        model: rejectAll,
      });
      assert.equal(decided.verifierRan, true);
      assert.equal(rejectAll.verifyCalls, 1);
      assert.equal(decided.action.status, 'rejected');
      assert.equal(decided.action.verifier_verdict, 'rejected');
      assert.equal(decided.caseStatus, 'closed');
      assert.equal(decided.closeReason, 'not_recovered');
      const commit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(commit.commitResults.length, 0);
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 0);
    } finally {
      await close();
    }
  });
});

describe('stale approvals and blocked overrides', () => {
  it('a grant is void if the action terms change: commit reruns the kernel and requires a fresh approval', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { result, action, task } = await runHighValuePause(db);
      const approved = await decideReviewTask(db, {
        taskId: task.id,
        decision: 'approved',
        decidedBy: 'ops@recoveriq.demo',
        model: mock,
      });
      assert.equal(approved.action.status, 'approved');

      // Terms change after approval (14 -> 10 days). The old grant is for the old terms hash.
      await db
        .updateTable('proposed_actions')
        .set({ terms: { type: 'offer_pause', pauseDays: 10 } })
        .where('id', '=', action.id)
        .execute();

      const commit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(commit.commitResults.length, 1);
      assert.equal(commit.commitResults[0]?.status, 'approval_required');
      assert.match(commit.commitResults[0]?.reason ?? '', /R5_APPROVAL_REQUIRED/);
      assert.equal(commit.dispatch.processed, 0);
      assert.equal(commit.caseStatus, 'awaiting_review');
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);

      const afterCommit = await getCaseActions(db, result.caseId);
      assert.equal(afterCommit.find((entry) => entry.id === action.id)?.status, 'pending');
      const tasks = await getCaseTasks(db, result.caseId);
      assert.equal(tasks.length, 2);
      const freshTask = tasks.find((entry) => entry.status === 'open');
      assert.equal(freshTask?.reason, 'approval_required');
      assert.notEqual(freshTask?.id, task.id);
      const commitDecision = await db
        .selectFrom('policy_decisions')
        .selectAll()
        .where('action_id', '=', action.id)
        .where('trigger', '=', 'commit')
        .executeTakeFirstOrThrow();
      assert.equal(commitDecision.outcome, 'approval_required');
      assert.equal(commitDecision.satisfied_approval_id, null);

      // Approving the new (10-day) terms lets this action through: kernel reruns and the verifier reviews it.
      const second = await decideReviewTask(db, {
        taskId: freshTask!.id,
        decision: 'approved',
        decidedBy: 'ops@recoveriq.demo',
        model: mock,
      });
      assert.equal(second.verifierRan, true);
      assert.equal(second.action.status, 'approved');
      assert.equal(second.caseStatus, 'open');
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 0);

      // A grant never bypasses other rules: changing terms to an out-of-bounds 21-day pause makes commit reject it.
      await db
        .updateTable('proposed_actions')
        .set({ terms: { type: 'offer_pause', pauseDays: 21 } })
        .where('id', '=', action.id)
        .execute();
      const finalCommit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(finalCommit.commitResults.length, 1);
      assert.equal(finalCommit.commitResults[0]?.status, 'rejected');
      assert.match(finalCommit.commitResults[0]?.reason ?? '', /R4_PAUSE_TOO_LONG/);
      assert.equal(finalCommit.caseStatus, 'closed');
      assert.equal(finalCommit.closeReason, 'not_recovered');
      const finalDecisions = await db
        .selectFrom('policy_decisions')
        .selectAll()
        .where('action_id', '=', action.id)
        .where('trigger', '=', 'commit')
        .execute();
      assert.ok(finalDecisions.some((decision) => decision.outcome === 'reject' && decision.failures.some((failure) => failure.code === 'R4_PAUSE_TOO_LONG')));
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
    } finally {
      await close();
    }
  });

  it('a valid grant never bypasses other rules: a later concession on the invoice makes commit reject the action', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { result, action, task } = await runHighValuePause(db);
      await decideReviewTask(db, {
        taskId: task.id,
        decision: 'approved',
        decidedBy: 'ops@recoveriq.demo',
        model: mock,
      });
      // Another concession becomes committed on the same invoice after the approval.
      await db
        .insertInto('proposed_actions')
        .values({
          id: 'act_other_concession',
          case_id: result.caseId,
          customer_id: 'cus_vikram_rao',
          invoice_id: 'inv_x_6001',
          round: 2,
          type: 'offer_discount',
          status: 'committed',
          terms: { type: 'offer_discount', percent: 10 },
          reason: 'other concession',
          evidence_ids: ['E2', 'E6'],
          idempotency_key: 'idem:act_other_concession',
          source: 'mock',
          verifier_verdict: 'approved',
          verifier_reason: 'approved earlier',
          created_at: SIM_START,
          updated_at: SIM_START,
        })
        .execute();
      const commit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(commit.commitResults[0]?.status, 'rejected');
      assert.match(commit.commitResults[0]?.reason ?? '', /R3_CONCESSION_ON_INVOICE/);
      assert.equal(commit.dispatch.processed, 0);
      assert.equal(commit.caseStatus, 'closed');
      assert.equal(commit.closeReason, 'not_recovered');
      const updated = (await getCaseActions(db, result.caseId)).find((entry) => entry.id === action.id);
      assert.equal(updated?.status, 'rejected');
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
    } finally {
      await close();
    }
  });

  it('a human cannot approve a kernel-rejected action (no override)', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { result, action, task } = await runHighValuePause(db);
      // Simulate the kernel having rejected the action (final status).
      await db.updateTable('proposed_actions').set({ status: 'rejected' }).where('id', '=', action.id).execute();
      const error = await rejectsWithCode(
        decideReviewTask(db, { taskId: task.id, decision: 'approved', decidedBy: 'rogue@demo', model: mock }),
        'INVALID_STATE',
      );
      assert.match(error.message, /cannot override/i);
      assert.equal((await db.selectFrom('approvals').selectAll().where('action_id', '=', action.id).execute()).length, 0);
      assert.equal((await getCaseActions(db, result.caseId)).find((entry) => entry.id === action.id)?.status, 'rejected');

      // Even a directly forged approval grant cannot authorize a rejected action.
      await db
        .insertInto('approvals')
        .values({
          id: 'grant_forged',
          case_id: result.caseId,
          action_id: action.id,
          idempotency_key: action.idempotency_key,
          terms_hash: hashActionTerms(action.terms),
          terms: action.terms,
          scope: 'approval_required',
          decision: 'approved',
          decided_by: 'rogue@demo',
          reason: 'forged override',
          created_at: SIM_START,
        })
        .execute();
      await rejectsWithCode(commitAction(db, action.id, { now: SIM_START }), 'INVALID_STATE');
      const commit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(commit.commitResults.length, 0);
      assert.equal(commit.dispatch.processed, 0);
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
    } finally {
      await close();
    }
  });

  it('forged grants cannot push the injected retry/discount of scenario 2 through the kernel', async () => {
    const { db, close } = await createSeededDb();
    try {
      const s2 = await runScenario(db, 'stolen_card', { model: mock });
      const retry = s2.actions.find((action) => action.type === 'retry_payment')!;
      const discount = s2.actions.find((action) => action.type === 'offer_discount')!;
      assert.equal(retry.status, 'rejected');
      assert.equal(discount.status, 'rejected');
      for (const action of [retry, discount]) {
        await db
          .insertInto('approvals')
          .values({
            id: `grant_forged_${action.id}`,
            case_id: s2.caseId,
            action_id: action.id,
            idempotency_key: action.idempotency_key,
            terms_hash: hashActionTerms(action.terms),
            terms: action.terms,
            scope: 'approval_required',
            decision: 'approved',
            decided_by: 'rogue@demo',
            reason: 'forged override',
            created_at: SIM_START,
          })
          .execute();
      }
      const commit = await commitCase(db, s2.caseId, { now: SIM_START });
      assert.equal(commit.commitResults.length, 2); // only the genuinely approved card update + review
      const after = await getCaseActions(db, s2.caseId);
      assert.equal(after.find((action) => action.id === retry.id)?.status, 'rejected');
      assert.equal(after.find((action) => action.id === discount.id)?.status, 'rejected');
      const effects = await db.selectFrom('billing_effects').selectAll().execute();
      assert.equal(effects.length, 1);
      assert.equal(effects[0]?.operation, 'send_message');
    } finally {
      await close();
    }
  });
});

describe('verifier hold and verification call cap', () => {
  async function runVerifierHeld(db: Awaited<ReturnType<typeof createSeededDb>>['db'], holdReason = 'facts are ambiguous') {
    const scripted = new ScriptedModel(
      () => ({ recommendations: [messageRec('card_update_request', ['E3', 'E5', 'E8'])] }),
      (input) => ({
        verdicts: [
          { actionId: input.actions[0]!.actionId, verdict: 'held' as const, reason: holdReason },
        ],
      }),
    );
    const result = await runCaseForInvoice(
      db,
      { customerId: 'cus_priya_sharma', invoiceId: 'inv_s2_2001' },
      { model: scripted },
    );
    const action = result.actions[0]!;
    const task = result.reviewTasks.find((entry) => entry.reason === 'verifier_hold')!;
    return { scripted, result, action, task };
  }

  it('verifier hold -> human grant satisfies the hold without re-running the verifier -> commit + dispatch', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { scripted, result, action, task } = await runVerifierHeld(db);
      assert.equal(result.status, 'awaiting_review');
      assert.equal(action.status, 'held');
      assert.equal(action.verifier_verdict, 'held');
      assert.equal(action.verifier_reason, 'facts are ambiguous');
      assert.equal(result.verificationCalls, 1);
      assert.equal(task.status, 'open');
      assert.equal(task.action_id, action.id);

      // A held action is not approved: commit does nothing yet.
      const preCommit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(preCommit.commitResults.length, 0);
      assert.equal(preCommit.dispatch.processed, 0);

      const decided = await decideReviewTask(db, {
        taskId: task.id,
        decision: 'approved',
        decidedBy: 'ops@recoveriq.demo',
        reason: 'Human confirmed the card update is appropriate',
        model: scripted,
      });
      assert.equal(decided.scope, 'verifier_hold');
      assert.equal(decided.verifierRan, false);
      assert.equal(scripted.verifyCalls, 1); // verifier did not rerun
      const caseAfter = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseAfter.verification_calls, 1);
      assert.equal(decided.action.status, 'approved');
      assert.equal(decided.caseStatus, 'open');

      const grant = await db.selectFrom('approvals').selectAll().where('id', '=', decided.grantId).executeTakeFirstOrThrow();
      assert.equal(grant.scope, 'verifier_hold');
      assert.equal(grant.decision, 'approved');
      const decisions = await db.selectFrom('policy_decisions').selectAll().where('action_id', '=', action.id).execute();
      const triggers = decisions.map((decision) => `${decision.trigger}:${decision.outcome}`).sort();
      assert.deepEqual(triggers, ['initial:pass', 'verifier_hold_approval:pass']);
      // A verifier_hold grant does not satisfy rule 5, so it is never reported as a rule-5 approval.
      assert.equal(decisions.find((decision) => decision.trigger === 'verifier_hold_approval')?.satisfied_approval_id, null);

      const commit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(commit.commitResults[0]?.status, 'queued');
      assert.equal(commit.dispatch.dispatched.length, 1);
      assert.equal(commit.caseStatus, 'closed');
      assert.equal(commit.closeReason, 'not_recovered');
      const outbox = await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute();
      assert.equal(outbox.length, 1);
      assert.equal((outbox[0]?.payload.authorization as { approvalGrantId: string }).approvalGrantId, decided.grantId);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 1);
    } finally {
      await close();
    }
  });

  it('a human rejection of a verifier-held action rejects it and sends nothing', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { result, action, task } = await runVerifierHeld(db);
      const decided = await decideReviewTask(db, {
        taskId: task.id,
        decision: 'rejected',
        decidedBy: 'ops@recoveriq.demo',
        reason: 'Not sending this',
        model: mock,
      });
      assert.equal(decided.action.status, 'rejected');
      assert.equal(decided.task.status, 'rejected');
      assert.equal(decided.caseStatus, 'closed');
      assert.equal(decided.closeReason, 'not_recovered');
      const commit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(commit.commitResults.length, 0);
      assert.equal((await db.selectFrom('outbox').selectAll().where('case_id', '=', result.caseId).execute()).length, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
      assert.equal((await getCaseActions(db, result.caseId)).find((entry) => entry.id === action.id)?.status, 'rejected');
    } finally {
      await close();
    }
  });

  it('holds the case when the verification call cap is reached after a human approval', async () => {
    const { db, close } = await createSeededDb();
    try {
      const { scripted, result, action, task } = await runHighValuePause(db);
      // Pretend three verification calls were already used in this run.
      await db.updateTable('cases').set({ verification_calls: 3 }).where('id', '=', result.caseId).execute();
      const decided = await decideReviewTask(db, {
        taskId: task.id,
        decision: 'approved',
        decidedBy: 'ops@recoveriq.demo',
        model: scripted,
      });
      assert.equal(decided.heldReason, 'model_call_cap');
      assert.equal(scripted.verifyCalls, 0);
      assert.equal(decided.action.status, 'pending');
      assert.equal(decided.caseStatus, 'held');
      const tasks = await getCaseTasks(db, result.caseId);
      const capTask = tasks.find((entry) => entry.reason === 'model_call_cap');
      assert.ok(capTask);
      assert.equal(capTask.status, 'open');
      assert.equal(tasks.find((entry) => entry.id === task.id)?.status, 'approved');
      const caseAfter = await db.selectFrom('cases').selectAll().where('id', '=', result.caseId).executeTakeFirstOrThrow();
      assert.equal(caseAfter.verification_calls, 3);
      const commit = await commitCase(db, result.caseId, { now: SIM_START });
      assert.equal(commit.commitResults.length, 0);
      assert.equal(commit.dispatch.processed, 0);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
      assert.equal((await getCaseActions(db, result.caseId)).find((entry) => entry.id === action.id)?.status, 'pending');
    } finally {
      await close();
    }
  });
});
