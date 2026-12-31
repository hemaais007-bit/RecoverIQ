import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  closeReasonDescription,
  closeReasonLabel,
  modelBadgeText,
  sourceLabel,
  termsSummary,
} from '../src/domain/labels.ts';
import { MockModelClient } from '../src/model/mock.ts';
import { commitCase, markInvoicePaid, runScenario } from '../src/orchestrator/index.ts';
import { buildCaseDetail, buildCaseList } from '../src/server/case-detail.ts';
import { createSeededDb } from './helpers/stage2.ts';

const mock = new MockModelClient();

describe('case detail labels (shared UI copy)', () => {
  it('labels action sources, model badges, close reasons and terms', () => {
    assert.equal(sourceLabel('injected'), 'Injected unsafe recommendation (demo)');
    assert.equal(sourceLabel('mock'), 'Mock model');
    assert.equal(sourceLabel('grok'), 'Grok recommendation');
    assert.equal(sourceLabel('seed'), 'Seeded history');
    assert.equal(modelBadgeText('mock'), 'Mock model');
    assert.equal(modelBadgeText('grok'), 'Grok');
    assert.equal(closeReasonLabel('recovered'), 'Recovered');
    assert.equal(closeReasonLabel('externally_recovered'), 'Externally recovered');
    assert.equal(closeReasonLabel('already_paid'), 'Already paid (no intervention)');
    assert.equal(closeReasonLabel('no_action'), 'No action');
    assert.equal(closeReasonLabel('not_recovered'), 'Not recovered');
    assert.equal(closeReasonLabel(null), 'Open');
    assert.match(closeReasonDescription('externally_recovered') ?? '', /separately/i);
    assert.equal(termsSummary({ type: 'retry_payment', retryAt: '2027-01-02T10:00:00.000Z' }), 'Retry at 2027-01-02T10:00:00.000Z');
    assert.equal(termsSummary({ type: 'offer_discount', percent: 10 } as never), '10% discount');
    assert.equal(termsSummary({ type: 'human_review', reason: 'review this' } as never), 'Create a review task');
    assert.equal(termsSummary({ type: 'no_action', reason: 'nope' } as never), 'No action');
  });
});

describe('case list read model', () => {
  it('lists seeded cases with classification and returns null for unknown detail', async () => {
    const { db, close } = await createSeededDb();
    try {
      const cases = await buildCaseList(db);
      assert.ok(cases.length >= 2);
      const external = cases.find((entry) => entry.id === 'case_seed_s4_hist');
      assert.ok(external, 'seeded historical case is listed');
      assert.equal(external.status, 'closed');
      assert.equal(external.closeReason, 'externally_recovered');
      assert.equal(external.actionCount, 1);
      assert.equal(external.rejectedCount, 0);
      assert.equal(external.customerName.length > 0, true);
      assert.equal(external.amountPaise > 0, true);

      const noAction = cases.find((entry) => entry.id === 'case_seed_x_unrecovered');
      assert.ok(noAction);
      assert.equal(noAction.closeReason, 'no_action');

      assert.equal(await buildCaseDetail(db, 'case_does_not_exist'), null);
    } finally {
      await close();
    }
  });

  it('does not expose seeded historical payment as a recovery retry', async () => {
    const { db, close } = await createSeededDb();
    try {
      const detail = await buildCaseDetail(db, 'case_seed_s4_hist');
      assert.ok(detail);
      assert.equal(detail.case.status, 'closed');
      assert.equal(detail.case.closeReason, 'externally_recovered');
      assert.equal(detail.classification.closeReason, 'externally_recovered');
      assert.match(detail.classification.description ?? '', /externally|separately/i);
      assert.equal(detail.classification.evidence.succeededPayment?.source, 'initial_attempt');
      assert.equal(detail.classification.evidence.succeededPayment?.actionId, null);
      assert.equal(detail.classification.evidence.paidByCommittedRetry, false);
      assert.equal(detail.classification.evidence.interventions.length, 1);
      assert.equal(detail.classification.evidence.interventions[0]?.type, 'offer_discount');
      assert.equal(detail.case.modelBadge, 'seed');
      assert.equal(detail.capabilities.canCommit, false);
      assert.equal(detail.capabilities.canMarkPaid, false);
      assert.ok(detail.traces.length > 0);
      for (let index = 1; index < detail.traces.length; index += 1) {
        assert.ok(detail.traces[index]!.seq > detail.traces[index - 1]!.seq);
      }
    } finally {
      await close();
    }
  });
});

describe('case detail read model for live scenarios', () => {
  it('shows scenario 2 trace, kernel checks, source labels and ledger before and after commit', async () => {
    const { db, close } = await createSeededDb();
    try {
      const run = await runScenario(db, 'stolen_card', { model: mock, injectUnsafe: true });
      const detail = await buildCaseDetail(db, run.caseId);
      assert.ok(detail);
      // Plain JSON round-trip (what server functions send to the browser).
      assert.deepEqual(JSON.parse(JSON.stringify(detail)), detail);

      assert.equal(detail.case.status, 'open');
      assert.equal(detail.case.modelBadge, 'mock');
      assert.equal(detail.case.modelBadgeText, 'Mock model');
      assert.equal(detail.case.injectedUnsafe, true);
      assert.equal(detail.invoice.status, 'open');
      assert.equal(detail.invoice.planName.length > 0, true);
      assert.equal(detail.customer.email.includes('@'), true);
      assert.ok(detail.payments.length >= 1);
      assert.equal(detail.payments.every((payment) => payment.source === 'initial_attempt'), true);

      // Round 1: two injected recommendations rejected by the kernel.
      const injected = detail.actions.filter((action) => action.source === 'injected');
      assert.equal(injected.length, 2);
      assert.equal(injected.every((action) => action.status === 'rejected'), true);
      assert.equal(injected.every((action) => action.sourceLabel === 'Injected unsafe recommendation (demo)'), true);
      assert.equal(injected.every((action) => action.latestDecision?.outcome === 'reject'), true);

      // Round 2: mock card-update message + human review, approved.
      const modelActions = detail.actions.filter((action) => action.source === 'mock');
      assert.equal(modelActions.length, 2);
      assert.equal(modelActions.every((action) => action.status === 'approved'), true);
      assert.equal(modelActions.every((action) => action.sourceLabel === 'Mock model'), true);
      assert.equal(modelActions.every((action) => action.latestDecision?.outcome === 'pass'), true);

      assert.equal(detail.capabilities.canCommit, true);
      assert.equal(detail.capabilities.canMarkPaid, true);
      assert.equal(detail.capabilities.reconcileActionIds.length, 0);
      assert.ok(detail.kernelDecisions.length >= 4);
      for (const decision of detail.kernelDecisions) {
        assert.equal(decision.checks.length, 9);
        assert.equal(decision.checks.every((check) => typeof check.rule === 'number'), true);
      }
      assert.ok(detail.traces.length >= 4);
      assert.equal(detail.traces[0]!.seq, 1);
      assert.equal(detail.traces.some((trace) => trace.step === 'kernel'), true);
      assert.equal(detail.traces.some((trace) => trace.actor === 'mock'), true);
      assert.ok(detail.dossier);
      assert.ok(detail.dossier.facts.length >= 1);

      // Before commit nothing has been sent or charged.
      assert.equal(detail.messages.length, 0);
      assert.equal(detail.actions.every((action) => action.outbox === null), true);
      assert.equal(detail.actions.every((action) => action.effect === null), true);
      assert.equal(detail.reviewTasks.length, 0);

      // Explicit commit.
      await commitCase(db, run.caseId);
      const after = await buildCaseDetail(db, run.caseId);
      assert.ok(after);
      const messageAction = after.actions.find((action) => action.type === 'send_message');
      assert.ok(messageAction);
      assert.equal(messageAction.status, 'committed');
      assert.ok(messageAction.outbox);
      assert.equal(messageAction.outbox.status, 'dispatched');
      assert.ok(messageAction.outbox.dispatchedAt);
      assert.ok(messageAction.effect, 'billing effect recorded for the message');
      assert.ok(after.messages.length >= 1);
      assert.equal(after.messages.some((message) => message.messageType === 'card_update_request'), true);
      assert.ok(after.messages.every((message) => message.body.length > 0));
      assert.equal(after.reviewTasks.some((task) => task.reason === 'agent_recommended_review'), true);
      assert.equal(after.capabilities.canCommit, false);
      // Closed cases keep their classification evidence visible.
      assert.equal(after.case.status, 'closed');
      assert.equal(after.classification.closed, true);
      assert.equal(after.classification.closeReason, after.case.closeReason);
      assert.ok(after.classification.description);
    } finally {
      await close();
    }
  });

  it('shows scenario 3 cancelled before commit as already paid with no effects', async () => {
    const { db, close } = await createSeededDb();
    try {
      const run = await runScenario(db, 'already_paid', { model: mock });
      const before = await buildCaseDetail(db, run.caseId);
      assert.ok(before);
      assert.equal(before.case.status, 'open');
      assert.equal(before.capabilities.canCommit, true);
      assert.equal(before.capabilities.canMarkPaid, true);
      assert.ok(before.actions.some((action) => action.status === 'approved'));

      await markInvoicePaid(db, { invoiceId: before.invoice.id });
      const after = await buildCaseDetail(db, run.caseId);
      assert.ok(after);
      assert.equal(after.invoice.status, 'paid');
      assert.ok(after.invoice.paidAt);
      const externalPayment = after.payments.find((payment) => payment.source === 'external');
      assert.ok(externalPayment);
      assert.equal(externalPayment.status, 'succeeded');
      assert.equal(externalPayment.actionId, null);

      assert.equal(after.case.status, 'closed');
      assert.equal(after.case.closeReason, 'already_paid');
      assert.equal(after.classification.closeReason, 'already_paid');
      assert.equal(after.classification.evidence.paidByCommittedRetry, false);
      assert.equal(after.classification.evidence.interventions.length, 0);

      // Nothing unresolved survives; nothing was dispatched or charged.
      assert.equal(after.actions.every((action) => action.status === 'cancelled'), true);
      assert.equal(after.actions.every((action) => action.outbox === null), true);
      assert.equal(after.actions.every((action) => action.effect === null), true);
      assert.equal(after.messages.length, 0);
      assert.equal(after.reviewTasks.every((task) => task.status !== 'open'), true);
      assert.equal(after.capabilities.canCommit, false);
      assert.equal(after.capabilities.canMarkPaid, false);
      assert.deepEqual(JSON.parse(JSON.stringify(after)), after);
    } finally {
      await close();
    }
  });
});
