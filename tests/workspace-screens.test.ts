import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { POLICY } from '../src/domain/policy/config.ts';
import { DEMO_OPERATOR, MESSAGE_TEMPLATES } from '../src/domain/demo.ts';
import { actionTypeLabel } from '../src/domain/labels.ts';
import { SIM_START } from '../src/domain/scenarios.ts';
import { decideReviewTask, getRecoverySummary, runScenario } from '../src/orchestrator/index.ts';
import { MockModelClient } from '../src/model/mock.ts';
import {
  getApprovalsData,
  getAuditData,
  getCaseWorkspace,
  getCustomersData,
  getDashboardData,
  getPaymentsData,
  getSettingsData,
  getShellData,
} from '../src/server/workspace.ts';
import { createSeededDb } from './helpers/stage2.ts';

const mock = new MockModelClient();

async function countRows(db: Awaited<ReturnType<typeof createSeededDb>>['db'], table: 'customers' | 'invoices' | 'payments' | 'cases' | 'approvals' | 'agent_traces'): Promise<number> {
  const rows = await db.selectFrom(table).selectAll().execute();
  return rows.length;
}

describe('workspace read models for the nine screens', () => {
  it('shell data comes from stored cases, customers, invoices and open tasks', async () => {
    const { db, close } = await createSeededDb();
    try {
      const shell = await getShellData(db);
      assert.equal(shell.simNow, SIM_START);
      assert.equal(shell.dbHealthy, true);
      assert.equal(shell.caseCount, await countRows(db, 'cases'));
      assert.equal(shell.search.cases.length, shell.caseCount);
      assert.equal(shell.search.customers.length, await countRows(db, 'customers'));
      assert.equal(shell.search.invoices.length, await countRows(db, 'invoices'));
      assert.equal(shell.openTaskCount, 0);
      assert.equal(shell.notifications.length, 0);
      assert.equal(shell.usingDevPglite, false);

      const held = await runScenario(db, 'billing_timeout', { model: mock });
      assert.equal(held.status, 'held');
      const withTask = await getShellData(db);
      assert.ok(withTask.openTaskCount >= 1);
      const notification = withTask.notifications.find((item) => item.href === `/cases/${held.caseId}`);
      assert.ok(notification);
      assert.equal(notification.tone, 'bad');
    } finally {
      await close();
    }
  });

  it('dashboard metrics, trend and performance match stored rows', async () => {
    const { db, close } = await createSeededDb();
    try {
      const dashboard = await getDashboardData(db);
      const summary = await getRecoverySummary(db);
      assert.deepEqual(dashboard.summary, summary);
      assert.equal(dashboard.cases.length, await countRows(db, 'cases'));
      assert.equal(dashboard.activeCaseCount, dashboard.cases.filter((item) => item.status !== 'closed').length);
      assert.ok(dashboard.priorityCases.length <= 5);
      assert.equal(dashboard.insights.length, 3);

      const openInvoices = await db.selectFrom('invoices').selectAll().where('status', '=', 'open').execute();
      assert.equal(dashboard.openInvoiceCount, openInvoices.length);
      assert.equal(
        dashboard.revenueAtRiskPaise,
        openInvoices.reduce((sum, invoice) => sum + invoice.amount_paise, 0),
      );
      const failedPayments = await db.selectFrom('payments').selectAll().where('status', '=', 'failed').execute();
      assert.equal(dashboard.failedPaymentCount, failedPayments.length);

      assert.equal(
        dashboard.trend.reduce((sum, item) => sum + item.closedCases, 0),
        summary.closedCases,
      );
      assert.equal(
        dashboard.performance.reduce((sum, item) => sum + item.count, 0),
        summary.closedCases,
      );
      assert.ok(dashboard.recentActivity.length <= 8);
      const caseIds = new Set(dashboard.cases.map((item) => item.id));
      for (const row of dashboard.cases) {
        assert.equal(typeof row.priorityBasis, 'string');
        assert.ok(row.priorityBasis.length > 0);
      }
      for (const activity of dashboard.recentActivity) {
        assert.ok(caseIds.has(activity.caseId));
      }
    } finally {
      await close();
    }
  });

  it('approvals pending and history come from stored tasks, actions and grants', async () => {
    const { db, close } = await createSeededDb();
    try {
      const before = await getApprovalsData(db);
      assert.equal(before.operator, DEMO_OPERATOR);
      assert.equal(before.pending.length, 0);
      assert.equal(before.history.length, 0);

      const run = await runScenario(db, 'high_value_review', { model: mock });
      const pendingData = await getApprovalsData(db);
      const item = pendingData.pending.find((entry) => entry.caseId === run.caseId);
      assert.ok(item, 'high-value scenario creates an approval task');
      assert.equal(item.taskReason, 'approval_required');
      assert.equal(item.risk, 'high');
      assert.equal(item.actionTypeLabel, actionTypeLabel(item.actionType));
      assert.ok(item.taskId.length > 0);

      const decided = await decideReviewTask(db, {
        taskId: item.taskId,
        decision: 'approved',
        decidedBy: DEMO_OPERATOR,
        reason: 'Approved by demo operator',
        model: mock,
      });
      assert.equal(decided.caseId, run.caseId);

      const after = await getApprovalsData(db);
      assert.equal(after.pending.some((entry) => entry.taskId === item.taskId), false);
      const history = after.history.find((entry) => entry.actionId === item.actionId);
      assert.ok(history);
      assert.equal(history.decision, 'approved');
      assert.equal(history.decidedBy, DEMO_OPERATOR);
      assert.equal(history.customerName, item.customerName);
    } finally {
      await close();
    }
  });

  it('customer profiles, risk and timeline are derived from stored records', async () => {
    const { db, close } = await createSeededDb();
    try {
      const data = await getCustomersData(db);
      assert.equal(data.customers.length, await countRows(db, 'customers'));
      const fraudPayment = await db
        .selectFrom('payments')
        .selectAll()
        .where('failure_code', 'in', [...POLICY.fraudFailureCodes])
        .executeTakeFirstOrThrow();
      const flagged = data.customers.find((customer) => customer.id === fraudPayment.customer_id);
      assert.ok(flagged);
      assert.equal(flagged.risk, 'high');
      assert.match(flagged.riskBasis, /fraud/i);

      for (const customer of data.customers) {
        assert.equal(customer.subscriptionNote, 'Derived from invoice status; there is no separate subscription table.');
        assert.equal(customer.paidInvoiceValuePaise, customer.invoices.filter((invoice) => invoice.status === 'paid').reduce((sum, invoice) => sum + invoice.amountPaise, 0));
        assert.equal(customer.openInvoiceValuePaise, customer.invoices.filter((invoice) => invoice.status === 'open').reduce((sum, invoice) => sum + invoice.amountPaise, 0));
        assert.equal(customer.invoices.length, (await db.selectFrom('invoices').selectAll().where('customer_id', '=', customer.id).execute()).length);
        assert.equal(customer.payments.length, (await db.selectFrom('payments').selectAll().where('customer_id', '=', customer.id).execute()).length);
        for (let index = 1; index < customer.timeline.length; index += 1) {
          assert.ok((customer.timeline[index - 1]?.at ?? '') >= (customer.timeline[index]?.at ?? ''));
        }
      }
    } finally {
      await close();
    }
  });

  it('payments link to the action case, not another case on the same invoice', async () => {
    const { db, close } = await createSeededDb();
    try {
      const invoice = await db.selectFrom('invoices').selectAll().where('id', '=', 'inv_s1_1001').executeTakeFirstOrThrow();
      const now = SIM_START;
      const baseCase = {
        customer_id: invoice.customer_id,
        invoice_id: invoice.id,
        scenario_key: null,
        status: 'open' as const,
        injected_unsafe: false,
        analysis_calls: 0,
        verification_calls: 0,
        close_reason: null,
        created_at: now,
        updated_at: now,
        closed_at: null,
      };
      await db.insertInto('cases').values({ ...baseCase, id: 'case_test_older' }).execute();
      await db.insertInto('cases').values({ ...baseCase, id: 'case_test_newer' }).execute();
      const retryTerms = { type: 'retry_payment' as const, retryAt: '2027-01-02T10:00:00.000Z' };
      await db
        .insertInto('proposed_actions')
        .values({
          id: 'act_test_retry',
          case_id: 'case_test_newer',
          customer_id: invoice.customer_id,
          invoice_id: invoice.id,
          round: 1,
          type: 'retry_payment',
          status: 'committed',
          terms: retryTerms,
          reason: 'test retry',
          evidence_ids: [],
          idempotency_key: 'idem:test_retry',
          source: 'mock',
          verifier_verdict: null,
          verifier_reason: null,
          created_at: now,
          updated_at: now,
        })
        .execute();
      await db
        .insertInto('payments')
        .values({
          id: 'pay_test_retry',
          invoice_id: invoice.id,
          customer_id: invoice.customer_id,
          amount_paise: invoice.amount_paise,
          status: 'succeeded',
          source: 'retry',
          action_id: 'act_test_retry',
          failure_code: null,
          failure_message: null,
          attempted_at: now,
          created_at: now,
        })
        .execute();

      const data = await getPaymentsData(db);
      const payment = data.payments.find((row) => row.id === 'pay_test_retry');
      assert.ok(payment);
      assert.equal(payment.caseId, 'case_test_newer');
      assert.equal(payment.actionId, 'act_test_retry');
      assert.equal(payment.retryAt, retryTerms.retryAt);
      const retry = data.retries.find((row) => row.actionId === 'act_test_retry');
      assert.ok(retry);
      assert.equal(retry.caseId, 'case_test_newer');
      assert.equal(retry.customerName, (await db.selectFrom('customers').selectAll().where('id', '=', invoice.customer_id).executeTakeFirstOrThrow()).name);
    } finally {
      await close();
    }
  });

  it('audit rows link human traces to the action in the trace input', async () => {
    const { db, close } = await createSeededDb();
    try {
      const invoice = await db.selectFrom('invoices').selectAll().where('id', '=', 'inv_s3_3001').executeTakeFirstOrThrow();
      const now = SIM_START;
      await db
        .insertInto('cases')
        .values({
          id: 'case_test_audit',
          customer_id: invoice.customer_id,
          invoice_id: invoice.id,
          scenario_key: null,
          status: 'open',
          injected_unsafe: false,
          analysis_calls: 0,
          verification_calls: 0,
          close_reason: null,
          created_at: now,
          updated_at: now,
          closed_at: null,
        })
        .execute();
      const baseAction = {
        case_id: 'case_test_audit',
        customer_id: invoice.customer_id,
        invoice_id: invoice.id,
        round: 1,
        status: 'pending' as const,
        evidence_ids: [],
        source: 'mock' as const,
        verifier_verdict: null,
        verifier_reason: null,
        created_at: now,
        updated_at: now,
      };
      await db
        .insertInto('proposed_actions')
        .values({
          ...baseAction,
          id: 'act_test_audit_target',
          type: 'retry_payment',
          terms: { type: 'retry_payment', retryAt: '2027-01-02T10:00:00.000Z' },
          reason: 'target action',
          idempotency_key: 'idem:test_audit_target',
        })
        .execute();
      await db
        .insertInto('proposed_actions')
        .values({
          ...baseAction,
          id: 'act_test_audit_other',
          type: 'human_review',
          terms: { type: 'human_review' },
          reason: 'other action',
          idempotency_key: 'idem:test_audit_other',
        })
        .execute();
      const baseTrace = {
        case_id: 'case_test_audit',
        actor: 'human' as const,
        output: null,
        reason: 'test trace',
        duration_ms: 0,
        created_at: now,
      };
      await db
        .insertInto('agent_traces')
        .values({
          ...baseTrace,
          id: 'trace_test_human_action',
          seq: 1,
          step: 'human_decision',
          input: { actionId: 'act_test_audit_target', decision: 'approved' },
          decision: 'approved',
        })
        .execute();
      await db
        .insertInto('agent_traces')
        .values({
          ...baseTrace,
          id: 'trace_test_operator_rerun',
          seq: 2,
          step: 'human_decision',
          input: { rerun: true },
          decision: 'rerun',
        })
        .execute();

      const audit = await getAuditData(db);
      const linked = audit.rows.find((row) => row.id === 'trace:trace_test_human_action');
      assert.ok(linked);
      assert.equal(linked.action, 'Retry payment');
      assert.equal(linked.caseId, 'case_test_audit');
      const rerun = audit.rows.find((row) => row.id === 'trace:trace_test_operator_rerun');
      assert.ok(rerun);
      assert.equal(rerun.action, 'Operator action');
    } finally {
      await close();
    }
  });

  it('settings values come from policy constants and workspace constants', async () => {
    const { db, close } = await createSeededDb();
    try {
      const settings = await getSettingsData(db);
      assert.equal(settings.workspace.operator, DEMO_OPERATOR);
      assert.deepEqual(settings.policy.fraudFailureCodes, [...POLICY.fraudFailureCodes]);
      assert.equal(settings.policy.maxDiscountPercent, POLICY.discount.maxPercent);
      assert.equal(settings.policy.discountApprovalAbovePaise, POLICY.discount.approvalAbovePaise);
      assert.equal(settings.policy.highValueInvoicePaise, POLICY.highValueInvoicePaise);
      assert.equal(settings.policy.maxPauseDays, POLICY.pause.maxDays);
      assert.equal(settings.policy.maxRetriesPerInvoice, POLICY.retry.maxPerInvoice);
      assert.equal(settings.policy.minRetrySpacingHours, POLICY.retry.minSpacingHours);
      assert.equal(settings.policy.minMessageSpacingHours, POLICY.message.minSpacingHours);
      assert.deepEqual(settings.policy.allowedMessageTypes, [...POLICY.message.allowedTypes]);
      assert.deepEqual(settings.messageTemplates, MESSAGE_TEMPLATES.map((template) => ({ ...template })));
      assert.equal(settings.counts.customers, await countRows(db, 'customers'));
      assert.equal(settings.counts.invoices, await countRows(db, 'invoices'));
      assert.equal(settings.counts.cases, await countRows(db, 'cases'));
      assert.equal(settings.counts.auditSteps, await countRows(db, 'agent_traces'));
    } finally {
      await close();
    }
  });

  it('case workspace reports unknown ids honestly instead of selecting another case', async () => {
    const { db, close } = await createSeededDb();
    try {
      const fallback = await getCaseWorkspace(db);
      assert.ok(fallback.detail);
      assert.equal(fallback.caseNotFound, false);
      assert.equal(fallback.requestedCaseId, null);

      const selected = await getCaseWorkspace(db, fallback.selectedCaseId as string);
      assert.equal(selected.caseNotFound, false);
      assert.equal(selected.detail?.case.id, fallback.selectedCaseId);
      assert.equal(selected.requestedCaseId, fallback.selectedCaseId);

      const missing = await getCaseWorkspace(db, 'case_does_not_exist');
      assert.equal(missing.caseNotFound, true);
      assert.equal(missing.detail, null);
      assert.equal(missing.selectedCaseId, null);
      assert.equal(missing.requestedCaseId, 'case_does_not_exist');
      assert.ok(missing.cases.length > 0);
    } finally {
      await close();
    }
  });
});
