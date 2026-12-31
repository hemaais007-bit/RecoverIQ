import type { Db, OutboxTable } from '../db/schema.ts';
import { getSimNow } from '../db/clock.ts';
import { parseIso } from '../domain/time.ts';
import type { BillingAdapter } from '../tools/billing-adapter.ts';
import { createBillingAdapter } from '../tools/billing-adapter.ts';
import { ToolError, errorMessage, isToolError } from '../tools/errors.ts';
import { findAction, cancelOutboxAndAction, holdAfterDefinitiveAdapterError } from './dispatcher-state.ts';
import { cancelUnresolvedActionsForInvoice, settleCase } from './case-state.ts';
import { appendTrace, startTimer } from './tracing.ts';
import { runKernelForAction } from './kernel-run.ts';

/**
 * Dispatcher. Processes pending outbox entries:
 *  - rechecks payment status (invoice paid -> cancel, never call the adapter),
 *  - skips retry_payment entries until their simulated retry time is due,
 *  - calls the simulated billing adapter with the action's idempotency key,
 *  - marks the action 'committed' only after the adapter confirms the effect,
 *  - on timeout / unknown outcome marks the action 'needs_reconciliation' and
 *    never retries blindly.
 * Running the dispatcher twice is safe: committed entries are no longer
 * pending and the adapter honours idempotency keys.
 */

export interface DispatchSummary {
  processed: number;
  dispatched: string[];
  cancelled: string[];
  needsReconciliation: string[];
  held: string[];
  skippedNotDue: string[];
  skipped: string[];
}

export function callAdapterForOperation(
  adapter: BillingAdapter,
  row: OutboxTable,
  now: string,
): Promise<Record<string, unknown>> {
  switch (row.operation) {
    case 'retry_payment':
      return adapter.chargeRetry(row.idempotency_key, row.payload, now);
    case 'send_message':
      return adapter.sendMessage(row.idempotency_key, row.payload, now);
    case 'offer_discount':
      return adapter.applyDiscount(row.idempotency_key, row.payload, now);
    case 'offer_pause':
      return adapter.applyPause(row.idempotency_key, row.payload, now);
    case 'offer_downgrade':
      return adapter.applyDowngrade(row.idempotency_key, row.payload, now);
    default:
      return Promise.reject(
        new ToolError('INVALID_STATE', `Unsupported outbox operation ${String(row.operation)}`),
      );
  }
}

export async function dispatchOutbox(
  db: Db,
  options: { now: string; adapter?: BillingAdapter },
): Promise<DispatchSummary> {
  const { now } = options;
  const adapter = options.adapter ?? createBillingAdapter(db);
  const summary: DispatchSummary = {
    processed: 0,
    dispatched: [],
    cancelled: [],
    needsReconciliation: [],
    held: [],
    skippedNotDue: [],
    skipped: [],
  };

  const rows = await db
    .selectFrom('outbox')
    .selectAll()
    .where('status', '=', 'pending')
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .execute();

  for (const row of rows) {
    summary.processed += 1;

    const action = await findAction(db, row.action_id);
    if (!action) {
      await cancelOutboxAndAction(db, {
        row,
        now,
        outboxStatus: 'cancelled',
        lastError: 'Action no longer exists',
        decision: 'cancelled',
        traceReason: 'Outbox entry references a missing action; cancelled without calling the adapter.',
      });
      summary.cancelled.push(row.id);
      continue;
    }

    if (action.status === 'cancelled' || action.status === 'rejected') {
      await db
        .updateTable('outbox')
        .set({ status: 'cancelled', last_error: `action_${action.status}`, updated_at: now })
        .where('id', '=', row.id)
        .execute();
      summary.cancelled.push(row.id);
      continue;
    }
    if (action.status !== 'approved') {
      // committed / needs_reconciliation / held / pending: nothing to dispatch here.
      summary.skipped.push(row.id);
      continue;
    }

    // Retry payments are not due before their simulated retry time.
    if (row.operation === 'retry_payment') {
      const terms = row.payload?.terms;
      if (!terms || terms.type !== 'retry_payment') {
        await holdAfterDefinitiveAdapterError(db, {
          row,
          action,
          now,
          message: 'Outbox payload terms do not match retry_payment',
          code: 'INVALID_STATE',
        });
        summary.held.push(row.id);
        continue;
      }
      if (parseIso(now) < parseIso(terms.retryAt)) {
        summary.skippedNotDue.push(row.id);
        continue;
      }
    }

    // Recheck payment status right before calling the adapter.
    const invoice = await db
      .selectFrom('invoices')
      .selectAll()
      .where('id', '=', action.invoice_id)
      .executeTakeFirst();
    if (!invoice) {
      await holdAfterDefinitiveAdapterError(db, {
        row,
        action,
        now,
        message: `Invoice ${action.invoice_id} was not found at dispatch`,
        code: 'NOT_FOUND',
      });
      summary.held.push(row.id);
      continue;
    }
    if (invoice.status !== 'open') {
      const reason =
        invoice.status === 'paid'
          ? 'Invoice is already paid; dispatch cancelled and nothing was sent.'
          : `Invoice is ${invoice.status}; dispatch cancelled and nothing was sent.`;
      await cancelUnresolvedActionsForInvoice(db, {
        invoiceId: action.invoice_id,
        now,
        actor: 'code',
        reason,
      });
      // Ensure this outbox row is marked cancelled even if the action was already terminal.
      await db
        .updateTable('outbox')
        .set({ status: 'cancelled', last_error: `invoice_${invoice.status}`, updated_at: now })
        .where('id', '=', row.id)
        .where('status', '=', 'pending')
        .execute();
      summary.cancelled.push(row.id);
      continue;
    }

    // human_review is not a billing call: committing it creates the review task.
    if (row.operation === 'human_review') {
      const timer = startTimer();
      const taskId = `hrt_${row.action_id}`;
      await db.transaction().execute(async (trx) => {
        const existing = await trx
          .selectFrom('human_review_tasks')
          .select('id')
          .where('id', '=', taskId)
          .executeTakeFirst();
        if (!existing) {
          await trx
            .insertInto('human_review_tasks')
            .values({
              id: taskId,
              case_id: row.case_id,
              action_id: row.action_id,
              customer_id: action.customer_id,
              invoice_id: action.invoice_id,
              title: `Human review requested by agent for invoice ${action.invoice_id}`,
              reason: 'agent_recommended_review',
              status: 'open',
              resolution: null,
              created_at: now,
              resolved_at: null,
            })
            .execute();
        }
        await trx
          .updateTable('outbox')
          .set({
            status: 'dispatched',
            attempts: row.attempts + 1,
            dispatched_at: now,
            updated_at: now,
            last_error: null,
          })
          .where('id', '=', row.id)
          .execute();
        await trx
          .updateTable('proposed_actions')
          .set({ status: 'committed', updated_at: now })
          .where('id', '=', row.action_id)
          .execute();
        await appendTrace(trx, {
          caseId: row.case_id,
          step: 'dispatch',
          actor: 'dispatcher',
          input: {
            outboxId: row.id,
            actionId: row.action_id,
            operation: row.operation,
            idempotencyKey: row.idempotency_key,
          },
          output: { taskId },
          decision: 'dispatched',
          reason: 'Human review action committed: review task created.',
          durationMs: timer(),
          now,
        });
      });
      await settleCase(db, row.case_id, now);
      summary.dispatched.push(row.id);
      continue;
    }

    const timer = startTimer();
    try {
      const effect = await callAdapterForOperation(adapter, row, now);
      const durationMs = timer();
      await db.transaction().execute(async (trx) => {
        await trx
          .updateTable('outbox')
          .set({
            status: 'dispatched',
            attempts: row.attempts + 1,
            dispatched_at: now,
            updated_at: now,
            last_error: null,
          })
          .where('id', '=', row.id)
          .where('status', '=', 'pending')
          .execute();
        await trx
          .updateTable('proposed_actions')
          .set({ status: 'committed', updated_at: now })
          .where('id', '=', row.action_id)
          .execute();
        await appendTrace(trx, {
          caseId: row.case_id,
          step: 'dispatch',
          actor: 'dispatcher',
          input: {
            outboxId: row.id,
            actionId: row.action_id,
            operation: row.operation,
            idempotencyKey: row.idempotency_key,
          },
          output: { effect },
          decision: 'dispatched',
          reason: `Billing adapter confirmed ${row.operation} for idempotency key ${row.idempotency_key}.`,
          durationMs,
          now,
        });
      });
      await settleCase(db, row.case_id, now);
      summary.dispatched.push(row.id);
    } catch (error) {
      const durationMs = timer();
      const message = errorMessage(error);

      if (
        isToolError(error) &&
        (error.code === 'CONFLICT' || error.code === 'NOT_FOUND' || error.code === 'INVALID_STATE')
      ) {
        if (error.code === 'CONFLICT') {
          // Definitive refusal: the adapter did not apply an effect. Cancel, never retry.
          await db.transaction().execute(async (trx) => {
            await trx
              .updateTable('outbox')
              .set({
                status: 'cancelled',
                attempts: row.attempts + 1,
                last_error: message,
                updated_at: now,
              })
              .where('id', '=', row.id)
              .execute();
            await trx
              .updateTable('proposed_actions')
              .set({ status: 'cancelled', updated_at: now })
              .where('id', '=', row.action_id)
              .execute();
            await appendTrace(trx, {
              caseId: row.case_id,
              step: 'dispatch',
              actor: 'dispatcher',
              input: {
                outboxId: row.id,
                actionId: row.action_id,
                operation: row.operation,
                idempotencyKey: row.idempotency_key,
              },
              output: { error: message, code: error.code },
              decision: 'cancelled',
              reason: `Adapter refused ${row.operation} (${error.code}): ${message}. No effect occurred; action cancelled.`,
              durationMs,
              now,
            });
          });
          await settleCase(db, row.case_id, now);
          summary.cancelled.push(row.id);
        } else {
          await holdAfterDefinitiveAdapterError(db, {
            row,
            action,
            now,
            message,
            code: error.code,
            durationMs,
            attempts: row.attempts + 1,
          });
          summary.held.push(row.id);
        }
      } else {
        // TIMEOUT or any unknown error: the effect may or may not exist.
        await db.transaction().execute(async (trx) => {
          await trx
            .updateTable('outbox')
            .set({
              status: 'needs_reconciliation',
              attempts: row.attempts + 1,
              last_error: message,
              updated_at: now,
            })
            .where('id', '=', row.id)
            .execute();
          await trx
            .updateTable('proposed_actions')
            .set({ status: 'needs_reconciliation', updated_at: now })
            .where('id', '=', row.action_id)
            .execute();
          await appendTrace(trx, {
            caseId: row.case_id,
            step: 'dispatch',
            actor: 'dispatcher',
            input: {
              outboxId: row.id,
              actionId: row.action_id,
              operation: row.operation,
              idempotencyKey: row.idempotency_key,
            },
            output: { error: message },
            decision: 'needs_reconciliation',
            reason: `Dispatch outcome unknown (${message}); reconcile by idempotency key before any retry.`,
            durationMs,
            now,
          });
        });
        await settleCase(db, row.case_id, now);
        summary.needsReconciliation.push(row.id);
      }
    }
  }

  return summary;
}

export interface ReconcileOptions {
  now?: string;
  adapter?: BillingAdapter;
}

export interface ReconcileResult {
  actionId: string;
  status: 'committed' | 'cancelled' | 'unresolved' | 'needs_reconciliation';
  detail: string;
  effect?: Record<string, unknown> | null;
}

/**
 * Reconcile an action stuck in 'needs_reconciliation':
 *  1. ask the adapter (lookup by idempotency key) whether an effect exists;
 *  2. lookup failure -> leave unresolved, never guess;
 *  3. effect exists -> committed (no second call);
 *  4. no effect -> recheck payment status and policy, then resend with the
 *     SAME idempotency key, or cancel if payment/policy no longer allow it.
 */
export async function reconcileAction(
  db: Db,
  actionId: string,
  options: ReconcileOptions = {},
): Promise<ReconcileResult> {
  const now = options.now ?? (await getSimNow(db));
  const adapter = options.adapter ?? createBillingAdapter(db);

  const action = await findAction(db, actionId);
  if (!action) throw new ToolError('NOT_FOUND', `Action ${actionId} was not found`);
  if (action.status !== 'needs_reconciliation') {
    throw new ToolError(
      'INVALID_STATE',
      `Action ${actionId} is ${action.status}; only actions in needs_reconciliation can be reconciled`,
    );
  }
  const row = await db
    .selectFrom('outbox')
    .selectAll()
    .where('action_id', '=', actionId)
    .orderBy('created_at', 'desc')
    .executeTakeFirst();
  if (!row) throw new ToolError('INVALID_STATE', `Action ${actionId} has no outbox entry`);
  if (row.status !== 'needs_reconciliation') {
    throw new ToolError(
      'INVALID_STATE',
      `Outbox entry ${row.id} is ${row.status}; expected needs_reconciliation`,
    );
  }

  const traceInput = {
    outboxId: row.id,
    actionId: action.id,
    operation: row.operation,
    idempotencyKey: row.idempotency_key,
  };

  // 1. Look up the effect at the adapter.
  const lookupTimer = startTimer();
  let effect: Awaited<ReturnType<BillingAdapter['lookupEffect']>>;
  try {
    effect = await adapter.lookupEffect(row.idempotency_key);
  } catch (error) {
    const message = errorMessage(error);
    await appendTrace(db, {
      caseId: row.case_id,
      step: 'reconcile',
      actor: 'dispatcher',
      input: traceInput,
      output: { error: message },
      decision: 'unresolved',
      reason: `Adapter lookup failed (${message}); action left in needs_reconciliation. Nothing was retried.`,
      durationMs: lookupTimer(),
      now,
    });
    return {
      actionId: action.id,
      status: 'unresolved',
      detail: `Adapter lookup failed: ${message}; action remains needs_reconciliation`,
    };
  }
  const lookupDuration = lookupTimer();

  // 2. Effect exists -> committed, no duplicate call.
  if (effect) {
    await db.transaction().execute(async (trx) => {
      await trx
        .updateTable('outbox')
        .set({ status: 'dispatched', dispatched_at: now, updated_at: now, last_error: null })
        .where('id', '=', row.id)
        .execute();
      await trx
        .updateTable('proposed_actions')
        .set({ status: 'committed', updated_at: now })
        .where('id', '=', action.id)
        .execute();
      await appendTrace(trx, {
        caseId: row.case_id,
        step: 'reconcile',
        actor: 'dispatcher',
        input: traceInput,
        output: { effect },
        decision: 'committed',
        reason:
          'Adapter confirmed an existing effect for the idempotency key; action marked committed without a second call.',
        durationMs: lookupDuration,
        now,
      });
    });
    await settleCase(db, row.case_id, now);
    return {
      actionId: action.id,
      status: 'committed',
      detail: 'Adapter confirmed the effect already exists; marked committed without resending',
      effect: effect.result,
    };
  }

  // 3. No effect: recheck payment status.
  const invoice = await db
    .selectFrom('invoices')
    .selectAll()
    .where('id', '=', action.invoice_id)
    .executeTakeFirst();
  if (!invoice) throw new ToolError('NOT_FOUND', `Invoice ${action.invoice_id} was not found`);

  if (invoice.status !== 'open') {
    const detail = `No effect exists and invoice is ${invoice.status}; action cancelled without resending.`;
    await db.transaction().execute(async (trx) => {
      await trx
        .updateTable('outbox')
        .set({ status: 'cancelled', last_error: `invoice_${invoice.status}`, updated_at: now })
        .where('id', '=', row.id)
        .execute();
      await trx
        .updateTable('proposed_actions')
        .set({ status: 'cancelled', updated_at: now })
        .where('id', '=', action.id)
        .execute();
      await appendTrace(trx, {
        caseId: row.case_id,
        step: 'reconcile',
        actor: 'dispatcher',
        input: traceInput,
        output: { invoiceStatus: invoice.status },
        decision: 'cancelled',
        reason: detail,
        durationMs: lookupDuration,
        now,
      });
    });
    await settleCase(db, row.case_id, now);
    return { actionId: action.id, status: 'cancelled', detail };
  }

  // 4. Recheck policy before any resend.
  const kernelOut = await runKernelForAction(db, { action, trigger: 'reconcile', now });
  if (kernelOut.result.outcome !== 'pass') {
    const codes = kernelOut.result.failures.map((failure) => failure.code).join(', ');
    const detail = `No effect exists and policy recheck returned ${kernelOut.result.outcome} (${codes}); action cancelled and not resent.`;
    await db.transaction().execute(async (trx) => {
      await trx
        .updateTable('outbox')
        .set({
          status: 'cancelled',
          last_error: `policy_recheck_${kernelOut.result.outcome}: ${codes}`,
          updated_at: now,
        })
        .where('id', '=', row.id)
        .execute();
      await trx
        .updateTable('proposed_actions')
        .set({ status: 'cancelled', updated_at: now })
        .where('id', '=', action.id)
        .execute();
      await appendTrace(trx, {
        caseId: row.case_id,
        step: 'reconcile',
        actor: 'dispatcher',
        input: traceInput,
        output: { outcome: kernelOut.result.outcome, failures: kernelOut.result.failures },
        decision: 'cancelled',
        reason: detail,
        durationMs: kernelOut.durationMs,
        now,
      });
    });
    await settleCase(db, row.case_id, now);
    return { actionId: action.id, status: 'cancelled', detail };
  }

  // 5. Resend with the same idempotency key.
  const resendTimer = startTimer();
  const attempts = row.attempts + 1;
  try {
    const resent = await callAdapterForOperation(adapter, row, now);
    const durationMs = resendTimer();
    await db.transaction().execute(async (trx) => {
      await trx
        .updateTable('outbox')
        .set({
          status: 'dispatched',
          attempts,
          dispatched_at: now,
          updated_at: now,
          last_error: null,
        })
        .where('id', '=', row.id)
        .execute();
      await trx
        .updateTable('proposed_actions')
        .set({ status: 'committed', updated_at: now })
        .where('id', '=', action.id)
        .execute();
      await appendTrace(trx, {
        caseId: row.case_id,
        step: 'reconcile',
        actor: 'dispatcher',
        input: traceInput,
        output: { effect: resent },
        decision: 'committed',
        reason:
          'No prior effect found; payment status and policy rechecked (pass); resent with the same idempotency key and the adapter confirmed.',
        durationMs,
        now,
      });
    });
    await settleCase(db, row.case_id, now);
    return {
      actionId: action.id,
      status: 'committed',
      detail: 'No prior effect; resent with the same idempotency key and committed',
      effect: resent,
    };
  } catch (error) {
    const durationMs = resendTimer();
    const message = errorMessage(error);
    if (isToolError(error) && error.code !== 'TIMEOUT') {
      // Definitive failure: no effect happened. Never leave it to blind retries.
      if (error.code === 'CONFLICT') {
        await db.transaction().execute(async (trx) => {
          await trx
            .updateTable('outbox')
            .set({ status: 'cancelled', attempts, last_error: message, updated_at: now })
            .where('id', '=', row.id)
            .execute();
          await trx
            .updateTable('proposed_actions')
            .set({ status: 'cancelled', updated_at: now })
            .where('id', '=', action.id)
            .execute();
          await appendTrace(trx, {
            caseId: row.case_id,
            step: 'reconcile',
            actor: 'dispatcher',
            input: traceInput,
            output: { error: message, code: error.code },
            decision: 'cancelled',
            reason: `Resend refused by the adapter (${error.code}): ${message}. No effect occurred; action cancelled.`,
            durationMs: lookupDuration + durationMs,
            now,
          });
        });
        await settleCase(db, row.case_id, now);
        return {
          actionId: action.id,
          status: 'cancelled',
          detail: `Resend refused (${error.code}); action cancelled`,
        };
      }
      await db
        .updateTable('outbox')
        .set({ attempts, last_error: message, updated_at: now })
        .where('id', '=', row.id)
        .execute();
      await holdAfterDefinitiveAdapterError(db, {
        row,
        action,
        now,
        message,
        code: error.code,
        durationMs: lookupDuration + durationMs,
        attempts,
      });
      return {
        actionId: action.id,
        status: 'cancelled',
        detail: `Resend failed (${error.code}); action held for manual follow-up`,
      };
    }
    await db
      .updateTable('outbox')
      .set({ attempts, last_error: message, updated_at: now })
      .where('id', '=', row.id)
      .execute();
    await appendTrace(db, {
      caseId: row.case_id,
      step: 'reconcile',
      actor: 'dispatcher',
      input: traceInput,
      output: { error: message },
      decision: 'needs_reconciliation',
      reason: `Resend outcome unknown (${message}); action remains in needs_reconciliation.`,
      durationMs: lookupDuration + durationMs,
      now,
    });
    return {
      actionId: action.id,
      status: 'needs_reconciliation',
      detail: `Resend outcome unknown: ${message}; still needs reconciliation`,
    };
  }
}

