import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  CasesTable,
  Db,
  HumanReviewTasksTable,
  ProposedActionsTable,
} from '../db/schema.ts';
import { getSimNow } from '../db/clock.ts';
import { hashActionTerms } from '../domain/policy/terms.ts';
import {
  isApprovalTaskReason,
  type ApprovalDecision,
  type ApprovalScope,
  type CaseStatus,
  type InvoiceStatus,
  type ReviewTaskReason,
} from '../domain/types.ts';
import { resolveModelClient } from '../model/factory.ts';
import type { ModelClient } from '../model/types.ts';
import { ToolError, errorMessage, parseInput } from '../tools/errors.ts';
import {
  cancelUnresolvedActionsForInvoice,
  getCaseOrThrow,
  holdCase,
  settleCase,
  type CancelForPaidInvoiceResult,
} from './case-state.ts';
import { describeFailures, runKernelForAction } from './kernel-run.ts';
import { applyVerifierVerdict } from './run-case.ts';
import { appendTrace } from './tracing.ts';
import { verifyCandidates } from './verifier.ts';

/**
 * Human approval handling.
 *
 * A human grant can ONLY satisfy the rule-5 approval requirement or a
 * verifier hold for the exact action (same action id, idempotency key and
 * terms hash). It never changes or bypasses any other rule: after every
 * approval the policy kernel is rerun, and the grant is void if terms change.
 * Approval grants are reusable for resends with the same idempotency key, so
 * safe commit and reconciliation never deadlock on a consumed grant.
 */

const DecideReviewTaskSchema = z.object({
  taskId: z.string().trim().min(1).max(80),
  decision: z.enum(['approved', 'rejected']),
  decidedBy: z.string().trim().min(1).max(120),
  reason: z.string().trim().max(500).optional(),
});

export interface DecideReviewTaskInput {
  taskId: string;
  decision: ApprovalDecision;
  decidedBy: string;
  reason?: string;
  /** Injected model client for tests; defaults to the explicit MODEL_MODE factory. */
  model?: ModelClient;
}

export interface ReviewDecisionResult {
  task: HumanReviewTasksTable;
  action: ProposedActionsTable;
  caseId: string;
  caseStatus: CaseStatus;
  closeReason: string | null;
  grantId: string;
  scope: ApprovalScope;
  decision: ApprovalDecision;
  verifierRan: boolean;
  heldReason?: string;
}

const INVOICE_ID_SCHEMA = z.object({
  invoiceId: z.string().trim().min(1).max(80),
});

export async function decideReviewTask(
  db: Db,
  input: DecideReviewTaskInput,
): Promise<ReviewDecisionResult> {
  const parsed = parseInput(DecideReviewTaskSchema, input, 'decideReviewTask');
  const now = await getSimNow(db);

  const task = await db
    .selectFrom('human_review_tasks')
    .selectAll()
    .where('id', '=', parsed.taskId)
    .executeTakeFirst();
  if (!task) throw new ToolError('NOT_FOUND', `Review task ${parsed.taskId} was not found`);
  if (task.status !== 'open') {
    throw new ToolError('CONFLICT', `Review task ${task.id} is already ${task.status}`);
  }
  if (!isApprovalTaskReason(task.reason) || !task.action_id) {
    throw new ToolError(
      'INVALID_STATE',
      `Review task ${task.id} (${task.reason}) is not an approval decision. Fix the data or rerun the case instead.`,
    );
  }
  const action = await db
    .selectFrom('proposed_actions')
    .selectAll()
    .where('id', '=', task.action_id)
    .executeTakeFirst();
  if (!action) throw new ToolError('NOT_FOUND', `Action ${task.action_id} was not found`);

  const scope: ApprovalScope = task.reason;

  // Blocked overrides: only a pending approval_required action or a verifier-held
  // action may receive a grant. Rejected actions can never be approved.
  if (scope === 'approval_required') {
    if (action.status === 'rejected') {
      throw new ToolError(
        'INVALID_STATE',
        `Action ${action.id} was rejected by the policy kernel; a human approval cannot override it.`,
      );
    }
    if (action.status !== 'pending') {
      throw new ToolError(
        'INVALID_STATE',
        `Action ${action.id} is ${action.status}; no approval is pending for it.`,
      );
    }
  } else if (action.status !== 'held' || action.verifier_verdict !== 'held') {
    throw new ToolError(
      'INVALID_STATE',
      `Action ${action.id} is ${action.status}${action.verifier_verdict ? ` (verifier: ${action.verifier_verdict})` : ''}; only a verifier-held action can be decided through a verifier_hold task.`,
    );
  }

  const grantId = `grant_${randomUUID()}`;
  await db
    .insertInto('approvals')
    .values({
      id: grantId,
      case_id: action.case_id,
      action_id: action.id,
      idempotency_key: action.idempotency_key,
      terms_hash: hashActionTerms(action.terms),
      terms: action.terms,
      scope,
      decision: parsed.decision,
      decided_by: parsed.decidedBy,
      reason: parsed.reason ?? null,
      created_at: now,
    })
    .execute();

  await db
    .updateTable('human_review_tasks')
    .set({
      status: parsed.decision === 'approved' ? 'approved' : 'rejected',
      resolution: parsed.reason ?? parsed.decision,
      resolved_at: now,
    })
    .where('id', '=', task.id)
    .execute();

  await appendTrace(db, {
    caseId: action.case_id,
    step: 'human_decision',
    actor: 'human',
    input: {
      taskId: task.id,
      actionId: action.id,
      scope,
      decision: parsed.decision,
      decidedBy: parsed.decidedBy,
    },
    output: { grantId },
    decision: parsed.decision,
    reason: parsed.reason ?? `Human ${parsed.decision} (${scope}) by ${parsed.decidedBy}`,
    durationMs: 0,
    now,
  });

  let verifierRan = false;
  let heldReason: string | undefined;

  if (parsed.decision === 'rejected') {
    await db
      .updateTable('proposed_actions')
      .set({ status: 'rejected', updated_at: now })
      .where('id', '=', action.id)
      .execute();
  } else {
    // Rerun the kernel after every approval; other rules still apply.
    const kernelOut = await runKernelForAction(db, {
      action,
      trigger: scope === 'approval_required' ? 'approval' : 'verifier_hold_approval',
      now,
    });
    const outcome = kernelOut.result.outcome;

    if (outcome === 'reject') {
      await db
        .updateTable('proposed_actions')
        .set({ status: 'rejected', updated_at: now })
        .where('id', '=', action.id)
        .execute();
    } else if (outcome === 'data_hold') {
      await db
        .updateTable('proposed_actions')
        .set({ status: 'held', updated_at: now })
        .where('id', '=', action.id)
        .execute();
      await holdCase(db, {
        caseRow: await getCaseOrThrow(db, action.case_id),
        reason: 'data_hold',
        title: 'Invoice data needs fixing: fix the data and rerun the case',
        detail: describeFailures(kernelOut.result),
        actionId: action.id,
        now,
      });
      heldReason = 'data_hold';
    } else if (outcome === 'approval_required') {
      // The grant did not satisfy rule 5 (e.g. terms or key mismatch). Never
      // ask for the same approval in a loop: hold the case for investigation.
      await db
        .updateTable('proposed_actions')
        .set({ status: 'pending', updated_at: now })
        .where('id', '=', action.id)
        .execute();
      await holdCase(db, {
        caseRow: await getCaseOrThrow(db, action.case_id),
        reason: 'approval_not_effective',
        title: 'Approval grant could not be applied: case held',
        detail: describeFailures(kernelOut.result),
        actionId: action.id,
        now,
      });
      heldReason = 'approval_not_effective';
    } else if (scope === 'verifier_hold') {
      // The grant satisfies the verifier hold; the verifier does not rerun.
      await db
        .updateTable('proposed_actions')
        .set({ status: 'approved', updated_at: now })
        .where('id', '=', action.id)
        .execute();
    } else {
      // approval_required + kernel pass: the verifier now reviews the action.
      verifierRan = true;
      const verified = await verifyAfterHumanApproval(db, action, now, input.model);
      heldReason = verified.heldReason;
    }
  }

  const settled = await settleCase(db, action.case_id, now);
  const updatedTask = await db
    .selectFrom('human_review_tasks')
    .selectAll()
    .where('id', '=', task.id)
    .executeTakeFirstOrThrow();
  const updatedAction = await db
    .selectFrom('proposed_actions')
    .selectAll()
    .where('id', '=', action.id)
    .executeTakeFirstOrThrow();

  return {
    task: updatedTask,
    action: updatedAction,
    caseId: action.case_id,
    caseStatus: settled.status,
    closeReason: settled.closeReason,
    grantId,
    scope,
    decision: parsed.decision,
    verifierRan,
    heldReason,
  };
}

async function verifyAfterHumanApproval(
  db: Db,
  action: ProposedActionsTable,
  now: string,
  modelOverride: ModelClient | undefined,
): Promise<{ heldReason?: string }> {
  let model: ModelClient;
  try {
    model = modelOverride ?? resolveModelClient(process.env);
  } catch (error) {
    await holdCase(db, {
      caseRow: await getCaseOrThrow(db, action.case_id),
      reason: 'model_not_configured',
      title: 'Model is not configured: case held',
      detail: errorMessage(error),
      actionId: action.id,
      now,
    });
    return { heldReason: 'model_not_configured' };
  }

  const dossier = await db
    .selectFrom('dossiers')
    .select(['facts'])
    .where('case_id', '=', action.case_id)
    .orderBy('created_at', 'desc')
    .executeTakeFirst();
  const facts = dossier?.facts ?? [];
  const freshCase: CasesTable = await getCaseOrThrow(db, action.case_id);
  const result = await verifyCandidates(db, {
    caseRow: freshCase,
    candidates: [action],
    facts,
    now,
    model,
  });

  if (result.status === 'failed') {
    const reasonByKind: Record<typeof result.kind, ReviewTaskReason> = {
      cap: 'model_call_cap',
      model_failure: 'verifier_model_failure',
      invalid_output: 'verifier_invalid_output',
      model_config: 'model_not_configured',
    };
    const titleByKind: Record<typeof result.kind, string> = {
      cap: 'Model call cap reached: case held',
      model_failure: 'Verifier model call failed: case held',
      invalid_output: 'Verifier returned invalid output: case held',
      model_config: 'Model is not configured: case held',
    };
    await holdCase(db, {
      caseRow: await getCaseOrThrow(db, action.case_id),
      reason: reasonByKind[result.kind],
      title: titleByKind[result.kind],
      detail: `${result.message}. The approved action was not applied and nothing was committed.`,
      actionId: action.id,
      now,
    });
    return { heldReason: reasonByKind[result.kind] };
  }

  if (result.status === 'verdicts') {
    for (const verdict of result.verdicts) {
      await applyVerifierVerdict(db, {
        action,
        verdict: verdict.verdict,
        reason: verdict.reason,
        now,
      });
    }
  }
  return {};
}

export interface MarkInvoicePaidInput {
  invoiceId: string;
}

export interface MarkInvoicePaidResult {
  invoice: {
    id: string;
    customer_id: string;
    status: InvoiceStatus;
    paid_at: string | null;
  };
  alreadyPaid: boolean;
  cancelled: CancelForPaidInvoiceResult;
}

/**
 * "Customer just paid" (scenario 3): mark the invoice paid as the simulated
 * billing system would report it, and cancel every pending/approved/held
 * action for it, its pending outbox entries and open review tasks. Actions
 * in needs_reconciliation are left for reconciliation. If safe commit or the
 * dispatcher runs later they recheck payment status and still send nothing.
 */
export async function markInvoicePaid(
  db: Db,
  input: MarkInvoicePaidInput,
): Promise<MarkInvoicePaidResult> {
  const parsed = parseInput(INVOICE_ID_SCHEMA, input, 'markInvoicePaid');
  const now = await getSimNow(db);

  return db.transaction().execute(async (trx) => {
    const invoice = await trx
      .selectFrom('invoices')
      .selectAll()
      .where('id', '=', parsed.invoiceId)
      .forUpdate()
      .executeTakeFirst();
    if (!invoice) throw new ToolError('NOT_FOUND', `Invoice ${parsed.invoiceId} was not found`);
    if (invoice.status === 'void') {
      throw new ToolError('CONFLICT', `Invoice ${invoice.id} is void and cannot be marked paid`);
    }

    const alreadyPaid = invoice.status === 'paid';
    if (!alreadyPaid) {
      await trx
        .updateTable('invoices')
        .set({ status: 'paid' as InvoiceStatus, paid_at: now })
        .where('id', '=', invoice.id)
        .execute();
      await trx
        .insertInto('payments')
        .values({
          id: `pay_${randomUUID()}`,
          invoice_id: invoice.id,
          customer_id: invoice.customer_id,
          amount_paise: invoice.amount_paise,
          status: 'succeeded',
          source: 'external',
          action_id: null,
          failure_code: null,
          failure_message: null,
          attempted_at: now,
          created_at: now,
        })
        .execute();
    }

    const cancelled = await cancelUnresolvedActionsForInvoice(trx, {
      invoiceId: invoice.id,
      now,
      actor: 'human',
      reason: `Customer just paid invoice ${invoice.id}; pending actions cancelled and nothing is sent.`,
    });

    const updated = await trx
      .selectFrom('invoices')
      .select(['id', 'customer_id', 'status', 'paid_at'])
      .where('id', '=', invoice.id)
      .executeTakeFirstOrThrow();

    return { invoice: updated, alreadyPaid, cancelled };
  });
}
