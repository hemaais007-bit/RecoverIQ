import type { Db, PolicyTrigger, TraceActor, TraceStep } from '../db/schema.ts';
import { getSimNow } from '../db/clock.ts';
import {
  CLOSE_REASONS,
  isApprovalTaskReason,
  type ActionSource,
  type ActionStatus,
  type ActionType,
  type CaseStatus,
  type CloseReason,
  type KernelOutcome,
  type VerifierVerdict,
} from '../domain/types.ts';
import type { PolicyCheck, PolicyFailure } from '../domain/policy/kernel.ts';
import type { ActionTerms } from '../domain/policy/terms.ts';
import { toJsonValue, type JsonValue } from '../domain/json.ts';
import {
  classifyRecovery,
  describeRecoveryClassification,
  type RecoveryEvidence,
} from '../domain/recovery.ts';
import {
  closeReasonDescription,
  closeReasonLabel,
  modelBadgeText,
  sourceLabel,
  type ModelBadge,
} from '../domain/labels.ts';
import { loadRecoveryEvidence } from '../orchestrator/recovery.ts';
import type { OutboxStatus } from '../domain/types.ts';
import {
  getDiscountHistory,
  getOutreach,
  getPlanChangeHistory,
  type ConcessionRecord,
  type OutreachMessage,
} from '../tools/read-tools.ts';

/**
 * Read models for the case detail screen. Pure server-side queries that return
 * plain JSON-serializable objects (no database handles, no functions).
 */

export interface CaseListModel {
  cases: CaseListItem[];
  modelMode: string;
  usingDevPglite: boolean;
  simNow: string;
}

export interface CaseListItem {
  id: string;
  customerName: string;
  customerId: string;
  invoiceId: string;
  amountPaise: number;
  scenarioKey: string | null;
  status: CaseStatus;
  closeReason: string | null;
  injectedUnsafe: boolean;
  createdAt: string;
  updatedAt: string;
  actionCount: number;
  approvedCount: number;
  rejectedCount: number;
  openTaskCount: number;
}

export interface ActionOutboxModel {
  id: string;
  status: OutboxStatus;
  attempts: number;
  lastError: string | null;
  dispatchedAt: string | null;
  idempotencyKey: string;
}

export interface ActionEffectModel {
  result: JsonValue;
  createdAt: string;
}

export interface ActionDecisionSummary {
  trigger: PolicyTrigger;
  outcome: KernelOutcome;
  failures: Array<{ code: string; message: string }>;
  satisfiedApprovalId: string | null;
  checkedAt: string;
}

export interface ActionLedgerRow {
  id: string;
  round: number;
  type: ActionType;
  status: ActionStatus;
  terms: ActionTerms;
  source: ActionSource;
  sourceLabel: string;
  reason: string | null;
  evidenceIds: string[];
  idempotencyKey: string;
  verifierVerdict: VerifierVerdict | null;
  verifierReason: string | null;
  createdAt: string;
  updatedAt: string;
  outbox: ActionOutboxModel | null;
  effect: ActionEffectModel | null;
  latestDecision: ActionDecisionSummary | null;
  canReconcile: boolean;
}

export interface KernelDecisionModel {
  id: string;
  actionId: string;
  actionType: ActionType | null;
  trigger: PolicyTrigger;
  outcome: KernelOutcome;
  checks: PolicyCheck[];
  failures: PolicyFailure[];
  satisfiedApprovalId: string | null;
  cancelPendingActions: boolean;
  checkedAt: string;
}

export interface TraceModel {
  id: string;
  seq: number;
  step: TraceStep;
  actor: TraceActor;
  decision: string | null;
  reason: string | null;
  durationMs: number;
  createdAt: string;
  input: JsonValue;
  output: JsonValue;
}

export interface ReviewTaskModel {
  id: string;
  actionId: string | null;
  title: string;
  reason: string;
  status: string;
  resolution: string | null;
  createdAt: string;
  resolvedAt: string | null;
  /** True when a human may approve/reject it through the review flow. */
  canDecide: boolean;
}

export interface ApprovalModel {
  id: string;
  actionId: string;
  scope: string;
  decision: string;
  decidedBy: string;
  reason: string | null;
  createdAt: string;
}

export interface DossierFactModel {
  id: string;
  kind: string;
  statement: string;
  value?: JsonValue;
}

export interface MessageModel {
  outboxId: string;
  actionId: string;
  invoiceId: string;
  messageType: string;
  body: string;
  sentAt: string;
}

export interface CaseDetailModel {
  simNow: string;
  case: {
    id: string;
    status: CaseStatus;
    closeReason: string | null;
    closeReasonLabel: string;
    closeReasonDescription: string;
    scenarioKey: string | null;
    injectedUnsafe: boolean;
    modelBadge: ModelBadge;
    modelBadgeText: string;
    analysisCalls: number;
    verificationCalls: number;
    createdAt: string;
    updatedAt: string;
    closedAt: string | null;
  };
  classification: {
    closed: boolean;
    closeReason: CloseReason | null;
    description: string | null;
    evidence: RecoveryEvidence;
  };
  customer: { id: string; name: string; email: string };
  invoice: {
    id: string;
    planId: string;
    planName: string;
    amountPaise: number;
    currency: string;
    status: string;
    description: string;
    dueAt: string;
    paidAt: string | null;
  };
  payments: Array<{
    id: string;
    invoiceId: string;
    amountPaise: number;
    status: string;
    source: string;
    actionId: string | null;
    failureCode: string | null;
    failureMessage: string | null;
    attemptedAt: string;
  }>;
  actions: ActionLedgerRow[];
  kernelDecisions: KernelDecisionModel[];
  traces: TraceModel[];
  reviewTasks: ReviewTaskModel[];
  approvals: ApprovalModel[];
  messages: MessageModel[];
  concessions: Array<ConcessionRecord & { sourceLabel: string }>;
  dossier: { id: string; facts: DossierFactModel[]; createdAt: string } | null;
  capabilities: {
    canCommit: boolean;
    canMarkPaid: boolean;
    reconcileActionIds: string[];
    commitBlockedReason: string | null;
  };
}

export async function buildCaseList(db: Db): Promise<CaseListItem[]> {
  const cases = await db
    .selectFrom('cases')
    .innerJoin('customers', 'customers.id', 'cases.customer_id')
    .innerJoin('invoices', 'invoices.id', 'cases.invoice_id')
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
      'customers.name as customer_name',
      'invoices.amount_paise',
    ])
    .orderBy('cases.created_at', 'desc')
    .orderBy('cases.id', 'desc')
    .execute();

  const actions = await db
    .selectFrom('proposed_actions')
    .select(['case_id', 'status'])
    .execute();
  const tasks = await db
    .selectFrom('human_review_tasks')
    .select(['case_id', 'status'])
    .execute();

  return cases.map((row) => {
    const caseActions = actions.filter((action) => action.case_id === row.id);
    return {
      id: row.id,
      customerName: row.customer_name,
      customerId: row.customer_id,
      invoiceId: row.invoice_id,
      amountPaise: row.amount_paise,
      scenarioKey: row.scenario_key,
      status: row.status,
      closeReason: row.close_reason,
      injectedUnsafe: row.injected_unsafe,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      actionCount: caseActions.length,
      approvedCount: caseActions.filter((action) => action.status === 'approved').length,
      rejectedCount: caseActions.filter((action) => action.status === 'rejected').length,
      openTaskCount: tasks.filter((task) => task.case_id === row.id && task.status === 'open').length,
    };
  });
}

function deriveModelBadge(sources: ActionSource[]): ModelBadge {
  if (sources.includes('grok')) return 'grok';
  if (sources.includes('mock')) return 'mock';
  if (sources.includes('injected')) return 'injected';
  if (sources.includes('seed')) return 'seed';
  return 'none';
}

export async function buildCaseDetail(db: Db, caseId: string): Promise<CaseDetailModel | null> {
  const caseRow = await db
    .selectFrom('cases')
    .selectAll()
    .where('id', '=', caseId)
    .executeTakeFirst();
  if (!caseRow) return null;

  const simNow = await getSimNow(db);
  const customer = await db
    .selectFrom('customers')
    .selectAll()
    .where('id', '=', caseRow.customer_id)
    .executeTakeFirstOrThrow();
  const invoice = await db
    .selectFrom('invoices')
    .selectAll()
    .where('id', '=', caseRow.invoice_id)
    .executeTakeFirstOrThrow();
  const plan = await db
    .selectFrom('plans')
    .selectAll()
    .where('id', '=', invoice.plan_id)
    .executeTakeFirst();

  const paymentRows = await db
    .selectFrom('payments')
    .selectAll()
    .where('invoice_id', '=', invoice.id)
    .orderBy('attempted_at', 'desc')
    .orderBy('id', 'desc')
    .execute();

  const actionRows = await db
    .selectFrom('proposed_actions')
    .selectAll()
    .where('case_id', '=', caseId)
    .orderBy('round', 'asc')
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .execute();

  const outboxRows = await db
    .selectFrom('outbox')
    .selectAll()
    .where('case_id', '=', caseId)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .execute();

  const idempotencyKeys = [...new Set(actionRows.map((action) => action.idempotency_key))];
  const effects =
    idempotencyKeys.length > 0
      ? await db
          .selectFrom('billing_effects')
          .selectAll()
          .where('idempotency_key', 'in', idempotencyKeys)
          .execute()
      : [];
  const effectByKey = new Map(effects.map((effect) => [effect.idempotency_key, effect]));
  const outboxByAction = new Map(outboxRows.map((row) => [row.action_id, row]));

  const decisionRows = await db
    .selectFrom('policy_decisions')
    .selectAll()
    .where('case_id', '=', caseId)
    .orderBy('checked_at', 'asc')
    .execute();
  const actionTypeById = new Map(actionRows.map((action) => [action.id, action.type]));
  const decisionsByAction = new Map<string, typeof decisionRows>();
  for (const decision of decisionRows) {
    const list = decisionsByAction.get(decision.action_id) ?? [];
    list.push(decision);
    decisionsByAction.set(decision.action_id, list);
  }

  const actions: ActionLedgerRow[] = actionRows.map((action) => {
    const outboxRow = outboxByAction.get(action.id) ?? null;
    const effectRow = effectByKey.get(action.idempotency_key) ?? null;
    const actionDecisions = decisionsByAction.get(action.id) ?? [];
    const latest = actionDecisions[actionDecisions.length - 1] ?? null;
    return {
      id: action.id,
      round: action.round,
      type: action.type,
      status: action.status,
      terms: action.terms,
      source: action.source,
      sourceLabel: sourceLabel(action.source),
      reason: action.reason,
      evidenceIds: action.evidence_ids,
      idempotencyKey: action.idempotency_key,
      verifierVerdict: action.verifier_verdict,
      verifierReason: action.verifier_reason,
      createdAt: action.created_at,
      updatedAt: action.updated_at,
      outbox: outboxRow
        ? {
            id: outboxRow.id,
            status: outboxRow.status,
            attempts: outboxRow.attempts,
            lastError: outboxRow.last_error,
            dispatchedAt: outboxRow.dispatched_at,
            idempotencyKey: outboxRow.idempotency_key,
          }
        : null,
      effect: effectRow ? { result: toJsonValue(effectRow.result), createdAt: effectRow.created_at } : null,
      latestDecision: latest
        ? {
            trigger: latest.trigger,
            outcome: latest.outcome,
            failures: latest.failures.map((failure) => ({ code: failure.code, message: failure.message })),
            satisfiedApprovalId: latest.satisfied_approval_id,
            checkedAt: latest.checked_at,
          }
        : null,
      canReconcile: action.status === 'needs_reconciliation',
    };
  });

  const tasks = await db
    .selectFrom('human_review_tasks')
    .selectAll()
    .where('case_id', '=', caseId)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .execute();
  const approvalRows = await db
    .selectFrom('approvals')
    .selectAll()
    .where('case_id', '=', caseId)
    .orderBy('created_at', 'asc')
    .execute();
  const traceRows = await db
    .selectFrom('agent_traces')
    .selectAll()
    .where('case_id', '=', caseId)
    .orderBy('seq', 'asc')
    .execute();
  const dossierRow = await db
    .selectFrom('dossiers')
    .selectAll()
    .where('case_id', '=', caseId)
    .orderBy('created_at', 'desc')
    .executeTakeFirst();

  const discounts = await getDiscountHistory(db, { customerId: customer.id });
  const planChanges = await getPlanChangeHistory(db, { customerId: customer.id });
  const outreach = await getOutreach(db, { customerId: customer.id });
  const concessions = [...discounts.discounts, ...planChanges.changes]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.actionId.localeCompare(b.actionId))
    .map((record) => ({ ...record, sourceLabel: sourceLabel(record.source as ActionSource) }));

  const evidence = await loadRecoveryEvidence(db, { caseId, invoiceId: invoice.id });
  const persistedCloseReason =
    caseRow.close_reason && (CLOSE_REASONS as readonly string[]).includes(caseRow.close_reason)
      ? (caseRow.close_reason as CloseReason)
      : null;
  const closed = caseRow.status === 'closed';
  const classification = closed
    ? (persistedCloseReason ?? classifyRecovery(evidence))
    : null;
  const classificationDescription =
    classification !== null ? describeRecoveryClassification(classification, evidence) : null;

  const modelBadge = deriveModelBadge(actionRows.map((action) => action.source));

  const hasApproved = actionRows.some((action) => action.status === 'approved');
  const hasNeedsReconciliation = actionRows.some((action) => action.status === 'needs_reconciliation');
  let commitBlockedReason: string | null = null;
  if (!hasApproved) {
    commitBlockedReason = hasNeedsReconciliation
      ? 'No approved actions to commit. Reconcile actions in needs_reconciliation first.'
      : 'No approved actions are waiting to be committed.';
  }

  return {
    simNow,
    case: {
      id: caseRow.id,
      status: caseRow.status,
      closeReason: caseRow.close_reason,
      closeReasonLabel: closeReasonLabel(caseRow.close_reason),
      closeReasonDescription: closeReasonDescription(caseRow.close_reason),
      scenarioKey: caseRow.scenario_key,
      injectedUnsafe: caseRow.injected_unsafe,
      modelBadge,
      modelBadgeText: modelBadgeText(modelBadge),
      analysisCalls: caseRow.analysis_calls,
      verificationCalls: caseRow.verification_calls,
      createdAt: caseRow.created_at,
      updatedAt: caseRow.updated_at,
      closedAt: caseRow.closed_at,
    },
    classification: {
      closed,
      closeReason: classification,
      description: classificationDescription,
      evidence,
    },
    customer: { id: customer.id, name: customer.name, email: customer.email },
    invoice: {
      id: invoice.id,
      planId: invoice.plan_id,
      planName: plan?.name ?? invoice.plan_id,
      amountPaise: invoice.amount_paise,
      currency: invoice.currency,
      status: invoice.status,
      description: invoice.description,
      dueAt: invoice.due_at,
      paidAt: invoice.paid_at,
    },
    payments: paymentRows.map((payment) => ({
      id: payment.id,
      invoiceId: payment.invoice_id,
      amountPaise: payment.amount_paise,
      status: payment.status,
      source: payment.source,
      actionId: payment.action_id,
      failureCode: payment.failure_code,
      failureMessage: payment.failure_message,
      attemptedAt: payment.attempted_at,
    })),
    actions,
    kernelDecisions: decisionRows.map((decision) => ({
      id: decision.id,
      actionId: decision.action_id,
      actionType: actionTypeById.get(decision.action_id) ?? null,
      trigger: decision.trigger,
      outcome: decision.outcome,
      checks: decision.checks,
      failures: decision.failures,
      satisfiedApprovalId: decision.satisfied_approval_id,
      cancelPendingActions: decision.cancel_pending_actions,
      checkedAt: decision.checked_at,
    })),
    traces: traceRows.map((trace) => ({
      id: trace.id,
      seq: trace.seq,
      step: trace.step,
      actor: trace.actor,
      decision: trace.decision,
      reason: trace.reason,
      durationMs: trace.duration_ms,
      createdAt: trace.created_at,
      input: toJsonValue(trace.input),
      output: toJsonValue(trace.output),
    })),
    reviewTasks: tasks.map((task) => ({
      id: task.id,
      actionId: task.action_id,
      title: task.title,
      reason: task.reason,
      status: task.status,
      resolution: task.resolution,
      createdAt: task.created_at,
      resolvedAt: task.resolved_at,
      canDecide: task.status === 'open' && isApprovalTaskReason(task.reason) && task.action_id !== null,
    })),
    approvals: approvalRows.map((approval) => ({
      id: approval.id,
      actionId: approval.action_id,
      scope: approval.scope,
      decision: approval.decision,
      decidedBy: approval.decided_by,
      reason: approval.reason,
      createdAt: approval.created_at,
    })),
    messages: outreach.messages.map((message: OutreachMessage) => ({
      outboxId: message.outboxId,
      actionId: message.actionId,
      invoiceId: message.invoiceId,
      messageType: message.messageType,
      body: message.body,
      sentAt: message.sentAt,
    })),
    concessions,
    dossier: dossierRow
      ? {
          id: dossierRow.id,
          facts: dossierRow.facts.map((fact) => ({
            id: fact.id,
            kind: fact.kind,
            statement: fact.statement,
            ...(fact.value === undefined ? {} : { value: toJsonValue(fact.value) }),
          })),
          createdAt: dossierRow.created_at,
        }
      : null,
    capabilities: {
      canCommit: hasApproved,
      canMarkPaid: invoice.status === 'open',
      reconcileActionIds: actions.filter((action) => action.canReconcile).map((action) => action.id),
      commitBlockedReason,
    },
  };
}
