import { randomUUID } from 'node:crypto';
import type {
  CasesTable,
  Db,
  HumanReviewTasksTable,
  TraceActor,
} from '../db/schema.ts';
import {
  isApprovalTaskReason,
  isNonBlockingTaskReason,
  type ActionStatus,
  type CaseStatus,
  type ReviewTaskReason,
} from '../domain/types.ts';
import { appendTrace } from './tracing.ts';
import { classifyCaseRecovery } from './recovery.ts';
import { describeRecoveryClassification } from '../domain/recovery.ts';
import { ToolError } from '../tools/errors.ts';

/**
 * Case state machine helpers shared by the orchestrator, safe commit,
 * dispatcher and review decisions.
 *
 * Case status:
 *   open            pipeline finished with approved actions ready to commit, or still running
 *   awaiting_review waiting for a human approval / verifier-hold decision
 *   held            stopped and needs attention (data hold, model failure/cap, timeout, reconciliation)
 *   closed          terminal (close_reason: recovered | not_recovered | already_paid | no_action)
 */

export async function getCaseOrThrow(db: Db, caseId: string): Promise<CasesTable> {
  const row = await db.selectFrom('cases').selectAll().where('id', '=', caseId).executeTakeFirst();
  if (!row) throw new ToolError('NOT_FOUND', `Case ${caseId} was not found`);
  return row;
}

export interface CreateReviewTaskInput {
  caseId: string;
  actionId: string | null;
  customerId: string;
  invoiceId: string;
  title: string;
  reason: ReviewTaskReason;
  now: string;
  id?: string;
}

export async function createReviewTask(
  db: Db,
  input: CreateReviewTaskInput,
): Promise<HumanReviewTasksTable> {
  const row: HumanReviewTasksTable = {
    id: input.id ?? `hrt_${randomUUID()}`,
    case_id: input.caseId,
    action_id: input.actionId,
    customer_id: input.customerId,
    invoice_id: input.invoiceId,
    title: input.title,
    reason: input.reason,
    status: 'open',
    resolution: null,
    created_at: input.now,
    resolved_at: null,
  };
  await db.insertInto('human_review_tasks').values(row).execute();
  return row;
}

export interface HoldCaseInput {
  caseRow: CasesTable;
  reason: ReviewTaskReason;
  title: string;
  detail: string;
  now: string;
  actionId?: string | null;
}

/** Put a case on hold and create a blocking (non-approvable) human review task explaining why. */
export async function holdCase(db: Db, input: HoldCaseInput): Promise<HumanReviewTasksTable> {
  const { caseRow, reason, title, detail, now } = input;
  await db
    .updateTable('cases')
    .set({ status: 'held' as CaseStatus, updated_at: now })
    .where('id', '=', caseRow.id)
    .execute();
  const task = await createReviewTask(db, {
    caseId: caseRow.id,
    actionId: input.actionId ?? null,
    customerId: caseRow.customer_id,
    invoiceId: caseRow.invoice_id,
    title,
    reason,
    now,
  });
  await appendTrace(db, {
    caseId: caseRow.id,
    step: 'case_held',
    actor: 'code',
    input: { reason },
    output: { taskId: task.id, title },
    decision: 'held',
    reason: `${title}: ${detail}`,
    durationMs: 0,
    now,
  });
  return task;
}

export interface SettleCaseResult {
  status: CaseStatus;
  closeReason: string | null;
}

/**
 * Recompute a case's status from its actions and open review tasks. Closed
 * cases stay closed. Called after every state change (commit, dispatch,
 * cancel, reconcile, human decision).
 */
export async function settleCase(db: Db, caseId: string, now: string): Promise<SettleCaseResult> {
  const caseRow = await db
    .selectFrom('cases')
    .selectAll()
    .where('id', '=', caseId)
    .executeTakeFirst();
  if (!caseRow) throw new ToolError('NOT_FOUND', `Case ${caseId} was not found`);
  if (caseRow.status === 'closed') {
    return { status: 'closed', closeReason: caseRow.close_reason };
  }

  const actions = await db
    .selectFrom('proposed_actions')
    .select(['id', 'type', 'status', 'verifier_verdict'])
    .where('case_id', '=', caseId)
    .execute();
  const tasks = await db
    .selectFrom('human_review_tasks')
    .select(['id', 'reason', 'status'])
    .where('case_id', '=', caseId)
    .where('status', '=', 'open')
    .execute();
  const invoice = await db
    .selectFrom('invoices')
    .select(['id', 'status'])
    .where('id', '=', caseRow.invoice_id)
    .executeTakeFirst();

  const blockingTask = tasks.some(
    (task) => !isApprovalTaskReason(task.reason) && !isNonBlockingTaskReason(task.reason),
  );
  const approvalTaskOpen = tasks.some((task) => isApprovalTaskReason(task.reason));
  const hardHeld = actions.some(
    (action) =>
      (action.status === 'held' && action.verifier_verdict !== 'held') ||
      action.status === 'needs_reconciliation' ||
      (action.status === 'pending' && false),
  );
  const verifierHeld = actions.some(
    (action) => action.status === 'held' && action.verifier_verdict === 'held',
  );
  const awaitingApproval = actions.some((action) => action.status === 'pending');
  const approvedReady = actions.some((action) => action.status === 'approved');

  let status: CaseStatus;
  if (blockingTask || hardHeld) status = 'held';
  else if (verifierHeld || awaitingApproval || approvalTaskOpen) status = 'awaiting_review';
  else if (approvedReady) status = 'open';
  else status = 'closed';

  if (status === 'closed') {
    // Recovery classification from preserved event history (payments.source/action_id,
    // committed interventions, invoice status). Written once here; closed cases are never reclassified.
    const { evidence, classification } = await classifyCaseRecovery(db, {
      caseId,
      invoiceId: caseRow.invoice_id,
    });
    const closeReason = classification;
    await db
      .updateTable('cases')
      .set({
        status: 'closed' as CaseStatus,
        close_reason: closeReason,
        closed_at: now,
        updated_at: now,
      })
      .where('id', '=', caseId)
      .execute();
    await appendTrace(db, {
      caseId,
      step: 'case_closed',
      actor: 'code',
      input: {
        actionStatuses: actions.map((action) => ({ id: action.id, type: action.type, status: action.status })),
        invoiceStatus: invoice?.status ?? null,
        evidence,
      },
      output: { closeReason },
      decision: closeReason,
      reason: `Case closed: ${describeRecoveryClassification(classification, evidence)}`,
      durationMs: 0,
      now,
    });
    return { status: 'closed', closeReason };
  }

  await db
    .updateTable('cases')
    .set({ status, updated_at: now })
    .where('id', '=', caseId)
    .execute();
  return { status, closeReason: null };
}

export interface CancelForPaidInvoiceInput {
  invoiceId: string;
  now: string;
  actor: TraceActor;
  reason: string;
  /** Limit cancellation to one case (default: every case on the invoice). */
  caseId?: string;
}

export interface CancelForPaidInvoiceResult {
  cancelledActionIds: string[];
  cancelledOutboxIds: string[];
  cancelledTaskIds: string[];
  affectedCaseIds: string[];
}

/**
 * Cancel every still-unresolved action (pending / approved / held) for an
 * invoice that is now paid, cancel its pending outbox entries and open review
 * tasks, and settle the affected cases. Actions in needs_reconciliation are
 * deliberately left alone: their effect is unknown and must be reconciled,
 * never cancelled blindly.
 */
export async function cancelUnresolvedActionsForInvoice(
  db: Db,
  input: CancelForPaidInvoiceInput,
): Promise<CancelForPaidInvoiceResult> {
  const { invoiceId, now, actor, reason } = input;
  const cancelStatuses: ActionStatus[] = ['pending', 'approved', 'held'];

  let query = db
    .selectFrom('proposed_actions')
    .selectAll()
    .where('invoice_id', '=', invoiceId)
    .where('status', 'in', cancelStatuses);
  if (input.caseId) query = query.where('case_id', '=', input.caseId);
  const actions = await query.execute();

  const result: CancelForPaidInvoiceResult = {
    cancelledActionIds: [],
    cancelledOutboxIds: [],
    cancelledTaskIds: [],
    affectedCaseIds: [...new Set(actions.map((action) => action.case_id))],
  };

  if (actions.length > 0) {
    const actionIds = actions.map((action) => action.id);
    await db
      .updateTable('proposed_actions')
      .set({ status: 'cancelled' as ActionStatus, updated_at: now })
      .where('id', 'in', actionIds)
      .execute();
    result.cancelledActionIds = actionIds;

    const outboxRows = await db
      .updateTable('outbox')
      .set({ status: 'cancelled', last_error: reason, updated_at: now })
      .where('action_id', 'in', actionIds)
      .where('status', '=', 'pending')
      .returning(['id'])
      .execute();
    result.cancelledOutboxIds = outboxRows.map((row) => row.id);
  }

  if (result.affectedCaseIds.length > 0) {
    const taskRows = await db
      .updateTable('human_review_tasks')
      .set({
        status: 'cancelled',
        resolution: reason,
        resolved_at: now,
      })
      .where('case_id', 'in', result.affectedCaseIds)
      .where('status', '=', 'open')
      .returning(['id'])
      .execute();
    result.cancelledTaskIds = taskRows.map((row) => row.id);
  }

  for (const caseId of result.affectedCaseIds) {
    await appendTrace(db, {
      caseId,
      step: 'human_decision',
      actor,
      input: { invoiceId, reason, cancelledActionIds: result.cancelledActionIds },
      output: {
        cancelledOutboxIds: result.cancelledOutboxIds,
        cancelledTaskIds: result.cancelledTaskIds,
      },
      decision: 'cancelled',
      reason,
      durationMs: 0,
      now,
    });
    await settleCase(db, caseId, now);
  }

  return result;
}
