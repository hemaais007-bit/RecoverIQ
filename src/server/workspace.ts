/**
 * Read-only view models for the redesigned screens.
 *
 * Every value here is read from the existing database tables or the existing
 * policy constants. Nothing in this file changes policy, commits, dispatches
 * or reconciles actions. Derived fields (priority, risk, next step) are
 * labelled as derived in the UI so they are not mistaken for stored facts.
 */

import type { Db } from '../db/schema.ts';
import { getSimNow } from '../db/clock.ts';
import { getRecoverySummary, type RecoverySummary } from '../orchestrator/recovery.ts';
import { POLICY } from '../domain/policy/config.ts';
import { APPROVAL_TASK_REASONS, isApprovalTaskReason, type ActionType } from '../domain/types.ts';
import { DEMO_OPERATOR, MESSAGE_TEMPLATES } from '../domain/demo.ts';
import type { ActionTerms } from '../domain/policy/terms.ts';
import {
  actionTypeLabel,
  closeReasonDescription,
  closeReasonLabel,
  outcomeLabel,
  statusLabel,
  termsSummary,
} from '../domain/labels.ts';
import { formatPaise } from '../domain/money.ts';
import { buildCaseDetail, type CaseDetailModel } from './case-detail.ts';
import { usingDevPglite } from './db.server.ts';

export type Priority = 'high' | 'medium' | 'low';
export type RiskLevel = 'high' | 'medium' | 'low';

export interface WorkspaceCase {
  id: string;
  customerId: string;
  customerName: string;
  customerEmail: string;
  invoiceId: string;
  invoiceDescription: string;
  invoiceStatus: string;
  planId: string;
  planName: string;
  amountPaise: number;
  scenarioKey: string | null;
  status: string;
  closeReason: string | null;
  injectedUnsafe: boolean;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  actionCount: number;
  approvedCount: number;
  rejectedCount: number;
  openTaskCount: number;
  openApprovalTaskCount: number;
  latestFailureCode: string | null;
  latestFailureMessage: string | null;
  nextRetryAt: string | null;
  priority: Priority;
  priorityBasis: string;
  hasNeedsReconciliation: boolean;
  latestOutcome: string | null;
  latestDecisionAt: string | null;
}

export interface WorkspaceActivity {
  id: string;
  caseId: string;
  customerName: string;
  step: string;
  actor: string;
  decision: string | null;
  reason: string | null;
  createdAt: string;
  durationMs: number;
}

export interface DashboardData {
  simNow: string;
  modelMode: string;
  usingDevPglite: boolean;
  summary: RecoverySummary;
  revenueAtRiskPaise: number;
  openInvoiceCount: number;
  failedPaymentCount: number;
  pendingApprovalCount: number;
  activeCaseCount: number;
  cases: WorkspaceCase[];
  priorityCases: WorkspaceCase[];
  trend: Array<{ month: string; recoveredPaise: number; externallyRecoveredPaise: number; closedCases: number }>;
  performance: Array<{ key: string; label: string; count: number }>;
  recentActivity: WorkspaceActivity[];
  insights: Array<{ title: string; detail: string; tone: 'info' | 'warn' | 'good' }>;
}

export interface ApprovalQueueItem {
  taskId: string;
  caseId: string;
  actionId: string;
  customerId: string;
  customerName: string;
  customerEmail: string;
  invoiceId: string;
  amountPaise: number;
  actionType: ActionType;
  actionTypeLabel: string;
  terms: ActionTerms;
  termsSummary: string;
  actionReason: string | null;
  taskTitle: string;
  taskReason: string;
  createdAt: string;
  risk: RiskLevel;
  riskBasis: string;
  policyFailures: Array<{ code: string; message: string }>;
}

export interface ApprovalHistoryItem {
  id: string;
  caseId: string;
  actionId: string;
  customerName: string;
  invoiceId: string;
  amountPaise: number;
  actionType: ActionType | null;
  termsSummary: string;
  scope: string;
  decision: string;
  decidedBy: string;
  reason: string | null;
  createdAt: string;
}

export interface ApprovalsData {
  simNow: string;
  pending: ApprovalQueueItem[];
  history: ApprovalHistoryItem[];
  operator: string;
}

export interface CustomerProfile {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  planName: string;
  planPricePaise: number;
  subscriptionStatus: string;
  subscriptionNote: string;
  paidInvoiceValuePaise: number;
  openInvoiceValuePaise: number;
  invoices: Array<{
    id: string;
    description: string;
    planName: string;
    amountPaise: number;
    status: string;
    dueAt: string;
    paidAt: string | null;
    createdAt: string;
  }>;
  payments: Array<{
    id: string;
    invoiceId: string;
    amountPaise: number;
    status: string;
    source: string;
    failureCode: string | null;
    failureMessage: string | null;
    attemptedAt: string;
  }>;
  recoveryAttempts: Array<{
    actionId: string;
    caseId: string;
    invoiceId: string;
    type: ActionType;
    typeLabel: string;
    status: string;
    termsSummary: string;
    source: string;
    createdAt: string;
  }>;
  risk: RiskLevel;
  riskBasis: string;
  timeline: Array<{
    id: string;
    at: string;
    kind: string;
    title: string;
    detail: string;
    tone: 'neutral' | 'good' | 'warn' | 'bad';
  }>;
}

export interface CustomersData {
  simNow: string;
  customers: CustomerProfile[];
}

export interface PaymentRow {
  id: string;
  customerId: string;
  customerName: string;
  invoiceId: string;
  invoiceDescription: string;
  amountPaise: number;
  status: string;
  source: string;
  actionId: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  attemptedAt: string;
  caseId: string | null;
  retryAt: string | null;
  retryStatus: string | null;
}

export interface RetryScheduleRow {
  actionId: string;
  caseId: string;
  customerName: string;
  invoiceId: string;
  retryAt: string;
  status: string;
  outboxStatus: string | null;
  attempts: number | null;
  lastError: string | null;
}

export interface PaymentsData {
  simNow: string;
  payments: PaymentRow[];
  retries: RetryScheduleRow[];
}

export interface AuditRow {
  id: string;
  at: string;
  event: string;
  actor: string;
  action: string;
  status: string;
  referenceId: string;
  caseId: string;
  customerName: string;
  invoiceId: string;
  reason: string | null;
  durationMs: number | null;
}

export interface AuditData {
  simNow: string;
  rows: AuditRow[];
}

export interface ShellTaskNotification {
  id: string;
  title: string;
  detail: string;
  tone: 'warn' | 'bad';
  href: string;
}

export interface ShellData {
  simNow: string;
  modelMode: string;
  usingDevPglite: boolean;
  dbHealthy: boolean;
  caseCount: number;
  openTaskCount: number;
  pendingApprovalCount: number;
  needsReconciliationCount: number;
  notifications: ShellTaskNotification[];
  search: {
    cases: Array<{ id: string; customerName: string; invoiceId: string; amountPaise: number; status: string }>;
    customers: Array<{ id: string; name: string; email: string }>;
    invoices: Array<{ id: string; customerName: string; description: string; amountPaise: number; status: string }>;
  };
}

export interface SettingsData {
  simNow: string;
  modelMode: string;
  usingDevPglite: boolean;
  workspace: {
    name: string;
    currency: string;
    operator: string;
    authNote: string;
  };
  policy: {
    fraudFailureCodes: string[];
    concessionWindowMonths: number;
    maxPerCustomerPerKind: number;
    maxPerInvoice: number;
    maxDiscountPercent: number;
    discountApprovalAbovePaise: number;
    highValueInvoicePaise: number;
    maxPauseDays: number;
    maxRetriesPerInvoice: number;
    minRetrySpacingHours: number;
    allowedMessageTypes: string[];
    minMessageSpacingHours: number;
    approvalTaskReasons: string[];
    countedStatuses: string[];
  };
  messageTemplates: Array<{ type: string; label: string }>;
  counts: {
    customers: number;
    invoices: number;
    payments: number;
    cases: number;
    openReviewTasks: number;
    approvalGrants: number;
    auditSteps: number;
  };
}

function priorityFor(input: {
  status: string;
  amountPaise: number;
  openApprovalTaskCount: number;
  hasNeedsReconciliation: boolean;
  failedPayment: boolean;
}): { priority: Priority; basis: string } {
  if (input.hasNeedsReconciliation) {
    return { priority: 'high', basis: 'An outbox entry needs reconciliation' };
  }
  if (input.status === 'awaiting_review' || input.openApprovalTaskCount > 0) {
    return { priority: 'high', basis: 'Human approval is waiting' };
  }
  if (input.status === 'held') {
    return { priority: 'high', basis: 'Case is held by the pipeline' };
  }
  if (input.amountPaise >= POLICY.highValueInvoicePaise) {
    return { priority: 'high', basis: `Invoice is at least ${formatPaise(POLICY.highValueInvoicePaise)}` };
  }
  if (input.status === 'open' && input.failedPayment) {
    return { priority: 'medium', basis: 'Open case with a failed payment' };
  }
  return { priority: 'low', basis: 'No active exception signal' };
}

async function loadWorkspaceCases(db: Db, simNow: string): Promise<WorkspaceCase[]> {
  const rows = await db
    .selectFrom('cases')
    .innerJoin('customers', 'customers.id', 'cases.customer_id')
    .innerJoin('invoices', 'invoices.id', 'cases.invoice_id')
    .leftJoin('plans', 'plans.id', 'invoices.plan_id')
    .select([
      'cases.id',
      'cases.customer_id',
      'cases.invoice_id',
      'cases.scenario_key',
      'cases.status',
      'cases.close_reason',
      'cases.injected_unsafe',
      'cases.created_at',
      'cases.updated_at',
      'cases.closed_at',
      'customers.name as customer_name',
      'customers.email as customer_email',
      'invoices.amount_paise',
      'invoices.status as invoice_status',
      'invoices.description as invoice_description',
      'invoices.plan_id',
      'plans.name as plan_name',
    ])
    .orderBy('cases.created_at', 'desc')
    .orderBy('cases.id', 'desc')
    .execute();

  const actions = await db.selectFrom('proposed_actions').selectAll().execute();
  const tasks = await db.selectFrom('human_review_tasks').selectAll().execute();
  const payments = await db
    .selectFrom('payments')
    .select(['invoice_id', 'status', 'failure_code', 'failure_message', 'attempted_at'])
    .orderBy('attempted_at', 'desc')
    .execute();
  const outbox = await db.selectFrom('outbox').select(['action_id', 'status']).execute();
  const decisions = await db
    .selectFrom('policy_decisions')
    .select(['case_id', 'outcome', 'checked_at'])
    .orderBy('checked_at', 'desc')
    .execute();

  return rows.map((row) => {
    const caseActions = actions.filter((action) => action.case_id === row.id);
    const caseTasks = tasks.filter((task) => task.case_id === row.id);
    const casePayments = payments.filter((payment) => payment.invoice_id === row.invoice_id);
    const latestFailed = casePayments.find((payment) => payment.status === 'failed') ?? null;
    const caseOutbox = outbox.filter((entry) => caseActions.some((action) => action.id === entry.action_id));
    const caseDecisions = decisions.filter((decision) => decision.case_id === row.id);
    const openApprovalTaskCount = caseTasks.filter(
      (task) => task.status === 'open' && isApprovalTaskReason(task.reason) && task.action_id !== null,
    ).length;
    const retryAction = caseActions
      .filter((action) => action.type === 'retry_payment' && action.terms.type === 'retry_payment')
      .filter((action) => action.status === 'pending' || action.status === 'approved' || action.status === 'committed')
      .filter((action) => {
        const entry = caseOutbox.find((item) => item.action_id === action.id);
        return !entry || entry.status === 'pending';
      })
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .find((action) => action.terms.type === 'retry_payment' && action.terms.retryAt >= simNow);
    const hasNeedsReconciliation =
      caseActions.some((action) => action.status === 'needs_reconciliation') ||
      caseOutbox.some((entry) => entry.status === 'needs_reconciliation');
    const priority = priorityFor({
      status: row.status,
      amountPaise: row.amount_paise,
      openApprovalTaskCount,
      hasNeedsReconciliation,
      failedPayment: latestFailed !== null,
    });

    return {
      id: row.id,
      customerId: row.customer_id,
      customerName: row.customer_name,
      customerEmail: row.customer_email,
      invoiceId: row.invoice_id,
      invoiceDescription: row.invoice_description,
      invoiceStatus: row.invoice_status,
      planId: row.plan_id,
      planName: row.plan_name ?? row.plan_id,
      amountPaise: row.amount_paise,
      scenarioKey: row.scenario_key,
      status: row.status,
      closeReason: row.close_reason,
      injectedUnsafe: row.injected_unsafe,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      closedAt: row.closed_at,
      actionCount: caseActions.length,
      approvedCount: caseActions.filter((action) => action.status === 'approved').length,
      rejectedCount: caseActions.filter((action) => action.status === 'rejected').length,
      openTaskCount: caseTasks.filter((task) => task.status === 'open').length,
      openApprovalTaskCount,
      latestFailureCode: latestFailed?.failure_code ?? null,
      latestFailureMessage: latestFailed?.failure_message ?? null,
      nextRetryAt:
        retryAction && retryAction.terms.type === 'retry_payment' ? retryAction.terms.retryAt : null,
      priority: priority.priority,
      priorityBasis: priority.basis,
      hasNeedsReconciliation,
      latestOutcome: caseDecisions[0]?.outcome ?? null,
      latestDecisionAt: caseDecisions[0]?.checked_at ?? null,
    };
  });
}

function countApprovalsNeedingDecision(
  tasks: Array<{ status: string; reason: string; action_id: string | null }>,
): number {
  return tasks.filter(
    (task) => task.status === 'open' && task.reason !== 'agent_recommended_review' && isApprovalTaskReason(task.reason) && task.action_id !== null,
  ).length;
}

export async function getShellData(db: Db): Promise<ShellData> {
  const simNow = await getSimNow(db);
  const cases = await db
    .selectFrom('cases')
    .innerJoin('customers', 'customers.id', 'cases.customer_id')
    .innerJoin('invoices', 'invoices.id', 'cases.invoice_id')
    .select([
      'cases.id',
      'cases.status',
      'cases.invoice_id',
      'customers.name as customer_name',
      'invoices.amount_paise',
    ])
    .orderBy('cases.created_at', 'desc')
    .execute();
  const customers = await db
    .selectFrom('customers')
    .select(['id', 'name', 'email'])
    .orderBy('name', 'asc')
    .execute();
  const invoices = await db
    .selectFrom('invoices')
    .innerJoin('customers', 'customers.id', 'invoices.customer_id')
    .select([
      'invoices.id',
      'invoices.description',
      'invoices.amount_paise',
      'invoices.status',
      'customers.name as customer_name',
    ])
    .orderBy('invoices.created_at', 'desc')
    .execute();
  const tasks = await db
    .selectFrom('human_review_tasks')
    .innerJoin('cases', 'cases.id', 'human_review_tasks.case_id')
    .innerJoin('customers', 'customers.id', 'human_review_tasks.customer_id')
    .select([
      'human_review_tasks.id',
      'human_review_tasks.title',
      'human_review_tasks.reason',
      'human_review_tasks.status',
      'human_review_tasks.action_id',
      'human_review_tasks.case_id',
      'customers.name as customer_name',
    ])
    .orderBy('human_review_tasks.created_at', 'desc')
    .execute();
  const openTasks = tasks.filter((task) => task.status === 'open');
  const pendingApprovalCount = countApprovalsNeedingDecision(tasks);
  const reconOutbox = await db
    .selectFrom('outbox')
    .select(['id', 'case_id', 'action_id', 'last_error'])
    .where('status', '=', 'needs_reconciliation')
    .execute();

  const notifications: ShellTaskNotification[] = [];
  for (const task of openTasks) {
    if (notifications.length >= 5) break;
    if (task.action_id !== null && isApprovalTaskReason(task.reason)) {
      notifications.push({
        id: `approval:${task.id}`,
        title: `Approval needed: ${task.customer_name}`,
        detail: task.title,
        tone: 'warn',
        href: '/approvals',
      });
    } else if (task.reason !== 'agent_recommended_review') {
      notifications.push({
        id: `task:${task.id}`,
        title: `Blocked task: ${task.customer_name}`,
        detail: task.title,
        tone: 'bad',
        href: `/cases/${task.case_id}`,
      });
    }
  }
  for (const entry of reconOutbox) {
    if (notifications.length >= 6) break;
    notifications.push({
      id: `recon:${entry.id}`,
      title: 'Outbox needs reconciliation',
      detail: `Case ${entry.case_id} · action ${entry.action_id}${entry.last_error ? ` · ${entry.last_error}` : ''}`,
      tone: 'warn',
      href: `/cases/${entry.case_id}`,
    });
  }

  return {
    simNow,
    modelMode: process.env.MODEL_MODE?.trim() || 'unset',
    usingDevPglite: usingDevPglite(),
    dbHealthy: true,
    caseCount: cases.length,
    openTaskCount: openTasks.length,
    pendingApprovalCount,
    needsReconciliationCount: reconOutbox.length,
    notifications,
    search: {
      cases: cases.map((row) => ({
        id: row.id,
        customerName: row.customer_name,
        invoiceId: row.invoice_id,
        amountPaise: row.amount_paise,
        status: row.status,
      })),
      customers: customers.map((row) => ({ id: row.id, name: row.name, email: row.email })),
      invoices: invoices.map((row) => ({
        id: row.id,
        customerName: row.customer_name,
        description: row.description,
        amountPaise: row.amount_paise,
        status: row.status,
      })),
    },
  };
}

export async function getDashboardData(db: Db): Promise<DashboardData> {
  const simNow = await getSimNow(db);
  const [cases, summary] = await Promise.all([loadWorkspaceCases(db, simNow), getRecoverySummary(db)]);

  const openInvoices = await db
    .selectFrom('invoices')
    .select(['amount_paise'])
    .where('status', '=', 'open')
    .execute();
  const failedPayments = await db
    .selectFrom('payments')
    .select(['id'])
    .where('status', '=', 'failed')
    .execute();
  const taskRows = await db
    .selectFrom('human_review_tasks')
    .select(['status', 'reason', 'action_id'])
    .execute();
  const closedRows = await db
    .selectFrom('cases')
    .innerJoin('invoices', 'invoices.id', 'cases.invoice_id')
    .select(['cases.id', 'cases.closed_at', 'cases.updated_at', 'cases.close_reason', 'invoices.amount_paise'])
    .where('cases.status', '=', 'closed')
    .execute();

  const monthMap = new Map<
    string,
    { month: string; recoveredPaise: number; externallyRecoveredPaise: number; closedCases: number }
  >();
  for (const row of closedRows) {
    const month = (row.closed_at ?? row.updated_at).slice(0, 7);
    const entry = monthMap.get(month) ?? {
      month,
      recoveredPaise: 0,
      externallyRecoveredPaise: 0,
      closedCases: 0,
    };
    entry.closedCases += 1;
    if (row.close_reason === 'recovered') entry.recoveredPaise += row.amount_paise;
    if (row.close_reason === 'externally_recovered') entry.externallyRecoveredPaise += row.amount_paise;
    monthMap.set(month, entry);
  }
  const trend = [...monthMap.values()].sort((a, b) => a.month.localeCompare(b.month));

  const performanceRows: Array<[keyof RecoverySummary['byClassification'], string]> = [
    ['recovered', 'Recovered'],
    ['externally_recovered', 'Externally recovered'],
    ['already_paid', 'Already paid'],
    ['no_action', 'No action'],
    ['not_recovered', 'Not recovered'],
  ];
  const performance = performanceRows.map(([key, label]) => ({
    key,
    label,
    count: summary.byClassification[key] ?? 0,
  }));

  const activityRows = await db
    .selectFrom('agent_traces')
    .innerJoin('cases', 'cases.id', 'agent_traces.case_id')
    .innerJoin('customers', 'customers.id', 'cases.customer_id')
    .select([
      'agent_traces.id',
      'agent_traces.case_id',
      'agent_traces.step',
      'agent_traces.actor',
      'agent_traces.decision',
      'agent_traces.reason',
      'agent_traces.duration_ms',
      'agent_traces.created_at',
      'customers.name as customer_name',
    ])
    .orderBy('agent_traces.created_at', 'desc')
    .orderBy('agent_traces.id', 'desc')
    .limit(8)
    .execute();

  const pendingApprovalCount = countApprovalsNeedingDecision(taskRows);
  const activeCases = cases.filter((item) => item.status !== 'closed');
  const priorityCases = [...activeCases]
    .sort((a, b) => {
      const rank: Record<Priority, number> = { high: 0, medium: 1, low: 2 };
      return rank[a.priority] - rank[b.priority] || b.amountPaise - a.amountPaise;
    })
    .slice(0, 5);

  const revenueAtRiskPaise = openInvoices.reduce((sum, invoice) => sum + invoice.amount_paise, 0);
  const insights: DashboardData['insights'] = [
    {
      title: `${summary.awaitingReviewCases} case${summary.awaitingReviewCases === 1 ? '' : 's'} await human review`,
      detail: `${pendingApprovalCount} approval task${pendingApprovalCount === 1 ? '' : 's'} can be decided now. ${summary.blockedCases} case${summary.blockedCases === 1 ? '' : 's'} held.`,
      tone: summary.awaitingReviewCases + summary.blockedCases > 0 ? 'warn' : 'good',
    },
    {
      title: `${failedPayments.length} failed payment attempt${failedPayments.length === 1 ? '' : 's'} on record`,
      detail: `${openInvoices.length} open invoice${openInvoices.length === 1 ? '' : 's'} total ${formatPaise(revenueAtRiskPaise)}. This is the unpaid invoice value in the database, not a forecast.`,
      tone: failedPayments.length > 0 ? 'info' : 'good',
    },
    {
      title: `${formatPaise(summary.recoveredRevenuePaise)} recovered from ${summary.byClassification.recovered} closed case${summary.byClassification.recovered === 1 ? '' : 's'}`,
      detail: `${Math.round(summary.recoveryRate * 100)}% recovery rate across ${summary.closedCases} closed case${summary.closedCases === 1 ? '' : 's'}. Already-paid cases are excluded.`,
      tone: summary.recoveredRevenuePaise > 0 ? 'good' : 'info',
    },
  ];

  return {
    simNow,
    modelMode: process.env.MODEL_MODE?.trim() || 'unset',
    usingDevPglite: usingDevPglite(),
    summary,
    revenueAtRiskPaise,
    openInvoiceCount: openInvoices.length,
    failedPaymentCount: failedPayments.length,
    pendingApprovalCount,
    activeCaseCount: activeCases.length,
    cases,
    priorityCases,
    trend,
    performance,
    recentActivity: activityRows.map((row) => ({
      id: row.id,
      caseId: row.case_id,
      customerName: row.customer_name,
      step: row.step,
      actor: row.actor,
      decision: row.decision,
      reason: row.reason,
      createdAt: row.created_at,
      durationMs: row.duration_ms,
    })),
    insights,
  };
}

export async function getApprovalsData(db: Db): Promise<ApprovalsData> {
  const simNow = await getSimNow(db);
  const tasks = await db
    .selectFrom('human_review_tasks')
    .innerJoin('cases', 'cases.id', 'human_review_tasks.case_id')
    .innerJoin('customers', 'customers.id', 'human_review_tasks.customer_id')
    .innerJoin('invoices', 'invoices.id', 'human_review_tasks.invoice_id')
    .select([
      'human_review_tasks.id',
      'human_review_tasks.case_id',
      'human_review_tasks.action_id',
      'human_review_tasks.customer_id',
      'human_review_tasks.invoice_id',
      'human_review_tasks.title',
      'human_review_tasks.reason',
      'human_review_tasks.status',
      'human_review_tasks.created_at',
      'customers.name as customer_name',
      'customers.email as customer_email',
      'invoices.amount_paise',
    ])
    .orderBy('human_review_tasks.created_at', 'asc')
    .execute();
  const actions = await db.selectFrom('proposed_actions').selectAll().execute();
  const decisions = await db
    .selectFrom('policy_decisions')
    .select(['action_id', 'outcome', 'failures', 'checked_at'])
    .orderBy('checked_at', 'desc')
    .execute();
  const pending = tasks
    .filter(
      (task) =>
        task.status === 'open' &&
        task.action_id !== null &&
        (APPROVAL_TASK_REASONS as readonly string[]).includes(task.reason),
    )
    .map((task) => {
      const action = actions.find((row) => row.id === task.action_id)!;
      const decision = decisions.find((row) => row.action_id === task.action_id);
      const risk: RiskLevel = task.amount_paise >= POLICY.highValueInvoicePaise ? 'high' : 'medium';
      return {
        taskId: task.id,
        caseId: task.case_id,
        actionId: action.id,
        customerId: task.customer_id,
        customerName: task.customer_name,
        customerEmail: task.customer_email,
        invoiceId: task.invoice_id,
        amountPaise: task.amount_paise,
        actionType: action.type,
        actionTypeLabel: actionTypeLabel(action.type),
        terms: action.terms,
        termsSummary: termsSummary(action.terms),
        actionReason: action.reason,
        taskTitle: task.title,
        taskReason: task.reason,
        createdAt: task.created_at,
        risk,
        riskBasis:
          risk === 'high'
            ? `Invoice value is at least the ${formatPaise(POLICY.highValueInvoicePaise)} high-value threshold`
            : 'Approval task is open; invoice is below the high-value threshold',
        policyFailures: (decision?.failures ?? []).map((failure) => ({ code: failure.code, message: failure.message })),
      };
    });

  const historyRows = await db
    .selectFrom('approvals')
    .innerJoin('cases', 'cases.id', 'approvals.case_id')
    .innerJoin('customers', 'customers.id', 'cases.customer_id')
    .innerJoin('invoices', 'invoices.id', 'cases.invoice_id')
    .select([
      'approvals.id',
      'approvals.case_id',
      'approvals.action_id',
      'approvals.scope',
      'approvals.decision',
      'approvals.decided_by',
      'approvals.reason',
      'approvals.created_at',
      'customers.name as customer_name',
      'invoices.id as invoice_id',
      'invoices.amount_paise',
      'approvals.terms',
    ])
    .orderBy('approvals.created_at', 'desc')
    .execute();
  const actionTypeById = new Map(actions.map((action) => [action.id, action.type]));
  const history: ApprovalHistoryItem[] = historyRows.map((row) => ({
    id: row.id,
    caseId: row.case_id,
    actionId: row.action_id,
    customerName: row.customer_name,
    invoiceId: row.invoice_id,
    amountPaise: row.amount_paise,
    actionType: actionTypeById.get(row.action_id) ?? null,
    termsSummary: termsSummary(row.terms),
    scope: row.scope,
    decision: row.decision,
    decidedBy: row.decided_by,
    reason: row.reason,
    createdAt: row.created_at,
  }));

  return { simNow, pending, history, operator: DEMO_OPERATOR };
}

export async function getCustomersData(db: Db): Promise<CustomersData> {
  const simNow = await getSimNow(db);
  const customers = await db.selectFrom('customers').selectAll().orderBy('name', 'asc').execute();
  const invoices = await db
    .selectFrom('invoices')
    .leftJoin('plans', 'plans.id', 'invoices.plan_id')
    .selectAll('invoices')
    .select('plans.name as plan_name')
    .orderBy('invoices.created_at', 'desc')
    .execute();
  const payments = await db.selectFrom('payments').selectAll().orderBy('attempted_at', 'desc').execute();
  const cases = await db.selectFrom('cases').selectAll().execute();
  const actions = await db.selectFrom('proposed_actions').selectAll().orderBy('created_at', 'desc').execute();

  const profiles: CustomerProfile[] = customers.map((customer) => {
    const customerInvoices = invoices.filter((invoice) => invoice.customer_id === customer.id);
    const customerPayments = payments.filter((payment) => payment.customer_id === customer.id);
    const customerCases = cases.filter((caseRow) => caseRow.customer_id === customer.id);
    const customerActions = actions.filter((action) => action.customer_id === customer.id);
    const latestInvoice = customerInvoices[0] ?? null;
    const openInvoiceValuePaise = customerInvoices
      .filter((invoice) => invoice.status === 'open')
      .reduce((sum, invoice) => sum + invoice.amount_paise, 0);
    const paidInvoiceValuePaise = customerInvoices
      .filter((invoice) => invoice.status === 'paid')
      .reduce((sum, invoice) => sum + invoice.amount_paise, 0);
    const failedPayments = customerPayments.filter((payment) => payment.status === 'failed');
    const hasFraud = failedPayments.some(
      (payment) => payment.failure_code !== null && (POLICY.fraudFailureCodes as readonly string[]).includes(payment.failure_code),
    );
    const highValueCase = customerCases.some((caseRow) => caseRow.status === 'awaiting_review' || caseRow.status === 'held');
    const risk: RiskLevel = hasFraud || highValueCase ? 'high' : failedPayments.length > 0 ? 'medium' : 'low';
    const riskBasis = hasFraud
      ? 'A stored payment failure has a fraud failure code'
      : highValueCase
        ? 'A case for this customer is held or awaits human review'
        : failedPayments.length > 0
          ? `${failedPayments.length} failed payment attempt${failedPayments.length === 1 ? '' : 's'} on record`
          : 'No failed payments on record';

    const timeline: CustomerProfile['timeline'] = [];
    for (const invoice of customerInvoices) {
      timeline.push({
        id: `invoice:${invoice.id}`,
        at: invoice.created_at,
        kind: 'Invoice',
        title: `Invoice created: ${invoice.description}`,
        detail: `${invoice.id} · ${formatPaise(invoice.amount_paise)} · status ${statusLabel(invoice.status)}`,
        tone: invoice.status === 'open' ? 'warn' : 'neutral',
      });
    }
    for (const payment of customerPayments) {
      timeline.push({
        id: `payment:${payment.id}`,
        at: payment.attempted_at,
        kind: 'Payment',
        title: payment.status === 'succeeded' ? 'Payment succeeded' : 'Payment failed',
        detail: `${payment.id} · ${formatPaise(payment.amount_paise)}${payment.failure_code ? ` · ${payment.failure_code}` : ''}`,
        tone: payment.status === 'succeeded' ? 'good' : 'bad',
      });
    }
    for (const action of customerActions) {
      timeline.push({
        id: `action:${action.id}`,
        at: action.created_at,
        kind: 'Recovery',
        title: `${actionTypeLabel(action.type)} — ${statusLabel(action.status)}`,
        detail: `${action.id} · ${termsSummary(action.terms)}`,
        tone: action.status === 'rejected' ? 'bad' : action.status === 'committed' ? 'good' : 'warn',
      });
    }
    timeline.sort((a, b) => b.at.localeCompare(a.at));

    return {
      id: customer.id,
      name: customer.name,
      email: customer.email,
      createdAt: customer.created_at,
      planName: latestInvoice?.plan_name ?? latestInvoice?.plan_id ?? 'No invoice',
      planPricePaise: latestInvoice?.amount_paise ?? 0,
      subscriptionStatus: openInvoiceValuePaise > 0 ? 'Payment attention' : 'Active',
      subscriptionNote: 'Derived from invoice status; there is no separate subscription table.',
      paidInvoiceValuePaise,
      openInvoiceValuePaise,
      invoices: customerInvoices.map((invoice) => ({
        id: invoice.id,
        description: invoice.description,
        planName: invoice.plan_name ?? invoice.plan_id,
        amountPaise: invoice.amount_paise,
        status: invoice.status,
        dueAt: invoice.due_at,
        paidAt: invoice.paid_at,
        createdAt: invoice.created_at,
      })),
      payments: customerPayments.map((payment) => ({
        id: payment.id,
        invoiceId: payment.invoice_id,
        amountPaise: payment.amount_paise,
        status: payment.status,
        source: payment.source,
        failureCode: payment.failure_code,
        failureMessage: payment.failure_message,
        attemptedAt: payment.attempted_at,
      })),
      recoveryAttempts: customerActions.map((action) => ({
        actionId: action.id,
        caseId: action.case_id,
        invoiceId: action.invoice_id,
        type: action.type,
        typeLabel: actionTypeLabel(action.type),
        status: action.status,
        termsSummary: termsSummary(action.terms),
        source: action.source,
        createdAt: action.created_at,
      })),
      risk,
      riskBasis,
      timeline,
    };
  });

  return { simNow, customers: profiles };
}

export async function getPaymentsData(db: Db): Promise<PaymentsData> {
  const simNow = await getSimNow(db);
  const paymentRows = await db
    .selectFrom('payments')
    .innerJoin('customers', 'customers.id', 'payments.customer_id')
    .innerJoin('invoices', 'invoices.id', 'payments.invoice_id')
    .select([
      'payments.id',
      'payments.customer_id',
      'payments.invoice_id',
      'payments.amount_paise',
      'payments.status',
      'payments.source',
      'payments.action_id',
      'payments.failure_code',
      'payments.failure_message',
      'payments.attempted_at',
      'customers.name as customer_name',
      'invoices.description as invoice_description',
    ])
    .orderBy('payments.attempted_at', 'desc')
    .orderBy('payments.id', 'desc')
    .execute();
  const cases = await db.selectFrom('cases').select(['id', 'invoice_id']).execute();
  const actions = await db
    .selectFrom('proposed_actions')
    .select(['id', 'case_id', 'customer_id', 'invoice_id', 'type', 'terms', 'status'])
    .execute();
  const outbox = await db.selectFrom('outbox').select(['action_id', 'status', 'attempts', 'last_error']).execute();
  const customerRows = await db.selectFrom('customers').select(['id', 'name']).execute();
  const actionById = new Map(actions.map((action) => [action.id, action]));
  const customerNameById = new Map(customerRows.map((row) => [row.id, row.name]));

  const payments: PaymentRow[] = paymentRows.map((row) => {
    const action = row.action_id ? actionById.get(row.action_id) : undefined;
    const caseRow = action
      ? cases.find((item) => item.id === action.case_id)
      : cases.find((item) => item.invoice_id === row.invoice_id);
    return {
      id: row.id,
      customerId: row.customer_id,
      customerName: row.customer_name,
      invoiceId: row.invoice_id,
      invoiceDescription: row.invoice_description,
      amountPaise: row.amount_paise,
      status: row.status,
      source: row.source,
      actionId: row.action_id,
      failureCode: row.failure_code,
      failureMessage: row.failure_message,
      attemptedAt: row.attempted_at,
      caseId: caseRow?.id ?? null,
      retryAt: action && action.terms.type === 'retry_payment' ? action.terms.retryAt : null,
      retryStatus: action?.status ?? null,
    };
  });

  const retries: RetryScheduleRow[] = actions
    .filter((action) => action.type === 'retry_payment' && action.terms.type === 'retry_payment')
    .map((action) => {
      const entry = outbox.find((item) => item.action_id === action.id);
      return {
        actionId: action.id,
        caseId: action.case_id,
        customerName: customerNameById.get(action.customer_id) ?? 'Unknown customer',
        invoiceId: action.invoice_id,
        retryAt: action.terms.type === 'retry_payment' ? action.terms.retryAt : '',
        status: action.status,
        outboxStatus: entry?.status ?? null,
        attempts: entry?.attempts ?? null,
        lastError: entry?.last_error ?? null,
      };
    })
    .sort((a, b) => a.retryAt.localeCompare(b.retryAt));

  return { simNow, payments, retries };
}

export async function getAuditData(db: Db): Promise<AuditData> {
  const simNow = await getSimNow(db);
  const traces = await db
    .selectFrom('agent_traces')
    .innerJoin('cases', 'cases.id', 'agent_traces.case_id')
    .innerJoin('customers', 'customers.id', 'cases.customer_id')
    .innerJoin('invoices', 'invoices.id', 'cases.invoice_id')
    .select([
      'agent_traces.id',
      'agent_traces.case_id',
      'agent_traces.step',
      'agent_traces.actor',
      'agent_traces.input',
      'agent_traces.decision',
      'agent_traces.reason',
      'agent_traces.duration_ms',
      'agent_traces.created_at',
      'customers.name as customer_name',
      'invoices.id as invoice_id',
    ])
    .orderBy('agent_traces.created_at', 'desc')
    .orderBy('agent_traces.id', 'desc')
    .execute();
  const actions = await db
    .selectFrom('proposed_actions')
    .select(['id', 'case_id', 'type', 'terms', 'status'])
    .execute();
  const grants = await db
    .selectFrom('approvals')
    .innerJoin('cases', 'cases.id', 'approvals.case_id')
    .innerJoin('customers', 'customers.id', 'cases.customer_id')
    .innerJoin('invoices', 'invoices.id', 'cases.invoice_id')
    .select([
      'approvals.id',
      'approvals.case_id',
      'approvals.action_id',
      'approvals.scope',
      'approvals.decision',
      'approvals.decided_by',
      'approvals.reason',
      'approvals.created_at',
      'approvals.terms',
      'customers.name as customer_name',
      'invoices.id as invoice_id',
    ])
    .execute();
  const actionById = new Map(actions.map((action) => [action.id, action]));

  const rows: AuditRow[] = [];
  for (const trace of traces) {
    const inputActionId =
      trace.input && typeof trace.input === 'object' && 'actionId' in trace.input && typeof trace.input.actionId === 'string'
        ? trace.input.actionId
        : null;
    const action = inputActionId ? actionById.get(inputActionId) : undefined;
    rows.push({
      id: `trace:${trace.id}`,
      at: trace.created_at,
      event: trace.step.replaceAll('_', ' '),
      actor: trace.actor,
      action: action
        ? actionTypeLabel(action.type)
        : trace.step === 'kernel'
          ? 'Policy evaluation'
          : trace.actor === 'human'
            ? 'Operator action'
            : trace.step.replaceAll('_', ' '),
      status: trace.decision ?? '—',
      referenceId: trace.id,
      caseId: trace.case_id,
      customerName: trace.customer_name,
      invoiceId: trace.invoice_id,
      reason: trace.reason,
      durationMs: trace.duration_ms,
    });
  }
  for (const grant of grants) {
    const action = actionById.get(grant.action_id);
    rows.push({
      id: `grant:${grant.id}`,
      at: grant.created_at,
      event: 'approval grant',
      actor: 'human',
      action: action ? actionTypeLabel(action.type) : 'Human approval',
      status: grant.decision,
      referenceId: grant.id,
      caseId: grant.case_id,
      customerName: grant.customer_name,
      invoiceId: grant.invoice_id,
      reason: grant.reason ?? `${grant.scope} · ${termsSummary(grant.terms)} · by ${grant.decided_by}`,
      durationMs: null,
    });
  }
  rows.sort((a, b) => b.at.localeCompare(a.at));

  return { simNow, rows };
}

export async function getSettingsData(db: Db): Promise<SettingsData> {
  const simNow = await getSimNow(db);
  const [customers, invoices, payments, cases, tasks, grants, traces] = await Promise.all([
    db.selectFrom('customers').select(['id']).execute(),
    db.selectFrom('invoices').select(['id']).execute(),
    db.selectFrom('payments').select(['id']).execute(),
    db.selectFrom('cases').select(['id']).execute(),
    db.selectFrom('human_review_tasks').select(['status']).execute(),
    db.selectFrom('approvals').select(['id']).execute(),
    db.selectFrom('agent_traces').select(['id']).execute(),
  ]);

  return {
    simNow,
    modelMode: process.env.MODEL_MODE?.trim() || 'unset',
    usingDevPglite: usingDevPglite(),
    workspace: {
      name: 'RecoverIQ demo workspace',
      currency: 'INR (₹)',
      operator: DEMO_OPERATOR,
      authNote:
        'Single-tenant demo with a fixed operator identity. A shared-password access gate can protect the workspace; individual roles and member management do not exist.',
    },
    policy: {
      fraudFailureCodes: [...POLICY.fraudFailureCodes],
      concessionWindowMonths: POLICY.concession.windowMonths,
      maxPerCustomerPerKind: POLICY.concession.maxPerCustomerPerKind,
      maxPerInvoice: POLICY.concession.maxPerInvoice,
      maxDiscountPercent: POLICY.discount.maxPercent,
      discountApprovalAbovePaise: POLICY.discount.approvalAbovePaise,
      highValueInvoicePaise: POLICY.highValueInvoicePaise,
      maxPauseDays: POLICY.pause.maxDays,
      maxRetriesPerInvoice: POLICY.retry.maxPerInvoice,
      minRetrySpacingHours: POLICY.retry.minSpacingHours,
      allowedMessageTypes: [...POLICY.message.allowedTypes],
      minMessageSpacingHours: POLICY.message.minSpacingHours,
      approvalTaskReasons: [...APPROVAL_TASK_REASONS],
      countedStatuses: [...POLICY.countedStatuses],
    },
    messageTemplates: MESSAGE_TEMPLATES.map((template) => ({ ...template })),
    counts: {
      customers: customers.length,
      invoices: invoices.length,
      payments: payments.length,
      cases: cases.length,
      openReviewTasks: tasks.filter((task) => task.status === 'open').length,
      approvalGrants: grants.length,
      auditSteps: traces.length,
    },
  };
}

/**
 * Decision Center and Agent Workspace need one selected case with its full
 * detail, plus the case selector list. This is a read-only wrapper around the
 * existing buildCaseDetail and workspace case query.
 */
export async function getCaseWorkspace(
  db: Db,
  caseId?: string,
): Promise<{
  simNow: string;
  cases: WorkspaceCase[];
  detail: CaseDetailModel | null;
  selectedCaseId: string | null;
  requestedCaseId: string | null;
  caseNotFound: boolean;
}> {
  const simNow = await getSimNow(db);
  const cases = await loadWorkspaceCases(db, simNow);
  const requestedCaseId = caseId?.trim() || null;
  const matched = requestedCaseId ? cases.find((item) => item.id === requestedCaseId) : undefined;
  const caseNotFound = requestedCaseId !== null && !matched;
  const selected = caseNotFound
    ? null
    : (matched ?? cases.find((item) => item.status !== 'closed') ?? cases[0] ?? null);
  const detail = selected ? await buildCaseDetail(db, selected.id) : null;
  return {
    simNow,
    cases,
    detail,
    selectedCaseId: selected?.id ?? null,
    requestedCaseId,
    caseNotFound,
  };
}

/** Human-readable helpers shared by server and client pages. */
export const workspaceLabels = {
  closeReasonLabel,
  closeReasonDescription,
  outcomeLabel,
};
