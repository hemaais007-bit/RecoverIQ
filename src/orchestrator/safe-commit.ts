import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db, OutboxPayload, ProposedActionsTable } from '../db/schema.ts';
import { getSimNow } from '../db/clock.ts';
import { renderCustomerMessage } from '../domain/customer-text.ts';
import { isMessageType } from '../domain/types.ts';
import type { AdapterFaults, BillingAdapter } from '../tools/billing-adapter.ts';
import { createBillingAdapter } from '../tools/billing-adapter.ts';
import { ToolError, parseInput } from '../tools/errors.ts';
import {
  cancelUnresolvedActionsForInvoice,
  createReviewTask,
  getCaseOrThrow,
  holdCase,
  settleCase,
} from './case-state.ts';
import { describeFailures, runKernelForAction } from './kernel-run.ts';
import { dispatchOutbox, type DispatchSummary } from './dispatcher.ts';
import { appendTrace } from './tracing.ts';
import { getCaseActions } from './run-case.ts';

/**
 * Safe commit.
 *
 * In ONE transaction: lock the invoice row (SELECT ... FOR UPDATE), reread the
 * payment status, re-evaluate the policy kernel immediately before execution
 * (any approval grant is checked against the exact action terms and key), and
 * only if the kernel passes save the outbox entry. The action stays
 * 'approved' until the dispatcher gets a confirmation from the billing
 * adapter; only then is it marked 'committed'.
 */

export interface CommitActionOptions {
  now: string;
}

export type CommitActionStatus =
  | 'queued'
  | 'already_committed'
  | 'already_queued'
  | 'no_action'
  | 'rejected'
  | 'data_hold'
  | 'approval_required'
  | 'cancelled_invoice_paid';

export interface CommitActionResult {
  actionId: string;
  status: CommitActionStatus;
  outboxId?: string;
  reason?: string;
}

const ActionIdSchema = z.string().trim().min(1).max(80);

export async function buildOutboxPayload(
  db: Db,
  action: ProposedActionsTable,
  input: {
    now: string;
    authorization: {
      verifierVerdict: string | null;
      approvalGrantId: string | null;
      policyDecisionId: string;
    };
  },
): Promise<OutboxPayload> {
  const payload: OutboxPayload = {
    actionId: action.id,
    caseId: action.case_id,
    customerId: action.customer_id,
    invoiceId: action.invoice_id,
    terms: action.terms,
    authorization: input.authorization,
    preparedAt: input.now,
  };

  if (action.terms.type === 'send_message') {
    if (!isMessageType(action.terms.messageType)) {
      throw new ToolError(
        'INVALID_STATE',
        `Action ${action.id} has unsupported message type ${String(action.terms.messageType)}`,
      );
    }
    // Customer text is generated here, by code, from fixed templates filled
    // with database values only. The model never supplies any of this text.
    const [customer, invoice, plan] = await Promise.all([
      db.selectFrom('customers').selectAll().where('id', '=', action.customer_id).executeTakeFirst(),
      db.selectFrom('invoices').selectAll().where('id', '=', action.invoice_id).executeTakeFirst(),
      db
        .selectFrom('invoices')
        .innerJoin('plans', 'plans.id', 'invoices.plan_id')
        .select(['plans.name as plan_name'])
        .where('invoices.id', '=', action.invoice_id)
        .executeTakeFirst(),
    ]);
    if (!customer || !invoice) {
      throw new ToolError(
        'INVALID_STATE',
        `Cannot render customer message for action ${action.id}: customer or invoice is missing`,
      );
    }
    const rendered = renderCustomerMessage(action.terms.messageType, {
      customerName: customer.name,
      planName: plan?.plan_name ?? invoice.plan_id,
      invoiceId: invoice.id,
      amountPaise: invoice.amount_paise,
    });
    payload.message = {
      messageType: rendered.messageType,
      body: rendered.body,
      template: 'fixed-code-template',
    };
  }

  return payload;
}

export async function commitAction(
  db: Db,
  actionIdInput: string,
  options: CommitActionOptions,
): Promise<CommitActionResult> {
  const actionId = parseInput(ActionIdSchema, actionIdInput, 'commitAction');
  const { now } = options;

  return db.transaction().execute(async (trx) => {
    const action = await trx
      .selectFrom('proposed_actions')
      .selectAll()
      .where('id', '=', actionId)
      .executeTakeFirst();
    if (!action) throw new ToolError('NOT_FOUND', `Action ${actionId} was not found`);

    // Lock the invoice row for the whole recheck + outbox insert.
    const invoice = await trx
      .selectFrom('invoices')
      .selectAll()
      .where('id', '=', action.invoice_id)
      .forUpdate()
      .executeTakeFirst();
    if (!invoice) throw new ToolError('NOT_FOUND', `Invoice ${action.invoice_id} was not found`);

    if (action.status === 'committed') {
      return { actionId: action.id, status: 'already_committed' };
    }

    if (action.type === 'no_action') {
      if (action.status !== 'approved') {
        throw new ToolError(
          'INVALID_STATE',
          `Action ${action.id} is ${action.status}; only an approved action can be committed`,
        );
      }
      await trx
        .updateTable('proposed_actions')
        .set({ status: 'committed', updated_at: now })
        .where('id', '=', action.id)
        .execute();
      await appendTrace(trx, {
        caseId: action.case_id,
        step: 'safe_commit',
        actor: 'code',
        input: { actionId: action.id, trigger: 'commit' },
        output: { status: 'no_action' },
        decision: 'committed',
        reason: 'no_action approved: nothing to execute, nothing enqueued.',
        durationMs: 0,
        now,
      });
      await settleCase(trx, action.case_id, now);
      return { actionId: action.id, status: 'no_action' };
    }

    if (action.status !== 'approved') {
      throw new ToolError(
        'INVALID_STATE',
        `Action ${action.id} is ${action.status}; only an approved action can be committed`,
      );
    }

    // Recheck payment status under the lock. If the invoice is no longer open,
    // cancel every unresolved action for it and send nothing.
    if (invoice.status !== 'open') {
      const detail =
        invoice.status === 'paid'
          ? 'Invoice is already paid; pending actions cancelled at safe commit and nothing is sent.'
          : `Invoice is ${invoice.status}; pending actions cancelled at safe commit and nothing is sent.`;
      await cancelUnresolvedActionsForInvoice(trx, {
        invoiceId: action.invoice_id,
        now,
        actor: 'code',
        reason: detail,
      });
      return {
        actionId: action.id,
        status: 'cancelled_invoice_paid',
        reason: detail,
      };
    }

    // Mandatory policy re-evaluation immediately before execution.
    const kernelOut = await runKernelForAction(trx, { action, trigger: 'commit', now });
    if (kernelOut.result.outcome !== 'pass') {
      const detail = describeFailures(kernelOut.result);
      if (kernelOut.result.outcome === 'reject') {
        await trx
          .updateTable('proposed_actions')
          .set({ status: 'rejected', updated_at: now })
          .where('id', '=', action.id)
          .execute();
        await settleCase(trx, action.case_id, now);
        return { actionId: action.id, status: 'rejected', reason: detail };
      }
      if (kernelOut.result.outcome === 'data_hold') {
        await trx
          .updateTable('proposed_actions')
          .set({ status: 'held', updated_at: now })
          .where('id', '=', action.id)
          .execute();
        const caseRow = await getCaseOrThrow(trx, action.case_id);
        await holdCase(trx, {
          caseRow,
          reason: 'data_hold',
          title: 'Invoice data needs fixing: fix the data and rerun the case',
          detail,
          actionId: action.id,
          now,
        });
        return { actionId: action.id, status: 'data_hold', reason: detail };
      }
      // approval_required: the approval is stale, void or was never granted.
      // The action goes back to pending with a fresh review task; it is NOT committed.
      await trx
        .updateTable('proposed_actions')
        .set({ status: 'pending', updated_at: now })
        .where('id', '=', action.id)
        .execute();
      await createReviewTask(trx, {
        caseId: action.case_id,
        actionId: action.id,
        customerId: action.customer_id,
        invoiceId: action.invoice_id,
        title: `Approve or reject ${action.type} for invoice ${action.invoice_id}`,
        reason: 'approval_required',
        now,
      });
      await settleCase(trx, action.case_id, now);
      return { actionId: action.id, status: 'approval_required', reason: detail };
    }

    const existingOutbox = await trx
      .selectFrom('outbox')
      .selectAll()
      .where('action_id', '=', action.id)
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
    if (existingOutbox) {
      if (existingOutbox.status === 'dispatched') {
        return { actionId: action.id, status: 'already_committed', outboxId: existingOutbox.id };
      }
      if (existingOutbox.status === 'pending') {
        return { actionId: action.id, status: 'already_queued', outboxId: existingOutbox.id };
      }
      throw new ToolError(
        'CONFLICT',
        `Action ${action.id} already has an outbox entry in status ${existingOutbox.status}`,
      );
    }

    const approvedGrant = await trx
      .selectFrom('approvals')
      .selectAll()
      .where('action_id', '=', action.id)
      .where('decision', '=', 'approved')
      .orderBy('created_at', 'desc')
      .executeTakeFirst();

    const authorization = {
      verifierVerdict: action.verifier_verdict,
      approvalGrantId: kernelOut.result.satisfiedApprovalId ?? approvedGrant?.id ?? null,
      policyDecisionId: kernelOut.policyDecisionId,
    };
    const payload = await buildOutboxPayload(trx, action, { now, authorization });

    const outboxId = `out_${randomUUID()}`;
    await trx
      .insertInto('outbox')
      .values({
        id: outboxId,
        case_id: action.case_id,
        action_id: action.id,
        idempotency_key: action.idempotency_key,
        operation: action.type,
        payload,
        status: 'pending',
        attempts: 0,
        last_error: null,
        created_at: now,
        updated_at: now,
        dispatched_at: null,
      })
      .execute();

    await appendTrace(trx, {
      caseId: action.case_id,
      step: 'safe_commit',
      actor: 'code',
      input: {
        actionId: action.id,
        trigger: 'commit',
        invoiceId: invoice.id,
        invoiceStatus: invoice.status,
        idempotencyKey: action.idempotency_key,
      },
      output: { outboxId, authorization },
      decision: 'queued',
      reason: `Safe commit passed: invoice row locked, payment status rechecked (${invoice.status}), policy re-evaluated (pass); outbox entry ${outboxId} saved for ${action.type}.`,
      durationMs: 0,
      now,
    });

    return { actionId: action.id, status: 'queued', outboxId };
  });
}

export interface CommitCaseOptions {
  now?: string;
  adapter?: BillingAdapter;
  faults?: AdapterFaults;
}

export interface CommitCaseResult {
  caseId: string;
  commitResults: CommitActionResult[];
  dispatch: DispatchSummary;
  caseStatus: string;
  closeReason: string | null;
}

/**
 * Commit every approved action of a case (each in its own safe-commit
 * transaction), then run the dispatcher over due outbox entries and settle
 * the case. The "Customer just paid" button is meant to be pressed before
 * this; if pressed after, safe commit's payment recheck cancels everything.
 */
export async function commitCase(
  db: Db,
  caseId: string,
  options: CommitCaseOptions = {},
): Promise<CommitCaseResult> {
  const now = options.now ?? (await getSimNow(db));
  const caseRow = await getCaseOrThrow(db, caseId);
  const actions = await getCaseActions(db, caseId);

  const commitResults: CommitActionResult[] = [];
  for (const action of actions) {
    if (action.status !== 'approved') continue;
    // Re-read the status: an earlier commit in this loop may have cancelled the
    // remaining actions (e.g. the invoice was paid) or settled the case.
    const current = await db
      .selectFrom('proposed_actions')
      .select(['status'])
      .where('id', '=', action.id)
      .executeTakeFirst();
    if (current?.status !== 'approved') continue;
    commitResults.push(await commitAction(db, action.id, { now }));
  }

  const adapter = options.adapter ?? createBillingAdapter(db, { faults: options.faults });
  const dispatch = await dispatchOutbox(db, { now, adapter });
  const settled = await settleCase(db, caseRow.id, now);
  return {
    caseId: caseRow.id,
    commitResults,
    dispatch,
    caseStatus: settled.status,
    closeReason: settled.closeReason,
  };
}
