import type { Db, OutboxTable, ProposedActionsTable } from '../db/schema.ts';
import { createReviewTask, settleCase } from './case-state.ts';
import { appendTrace } from './tracing.ts';

export async function findAction(
  db: Db,
  actionId: string,
): Promise<ProposedActionsTable | undefined> {
  return db
    .selectFrom('proposed_actions')
    .selectAll()
    .where('id', '=', actionId)
    .executeTakeFirst();
}

export interface CancelOutboxAndActionInput {
  row: OutboxTable;
  now: string;
  outboxStatus: 'cancelled';
  lastError: string;
  decision: string;
  traceReason: string;
}

/** Cancel an outbox entry whose action no longer exists (or cannot be dispatched). */
export async function cancelOutboxAndAction(
  db: Db,
  input: CancelOutboxAndActionInput,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('outbox')
      .set({
        status: input.outboxStatus,
        last_error: input.lastError,
        updated_at: input.now,
      })
      .where('id', '=', input.row.id)
      .execute();
    await appendTrace(trx, {
      caseId: input.row.case_id,
      step: 'dispatch',
      actor: 'dispatcher',
      input: { outboxId: input.row.id, actionId: input.row.action_id },
      output: null,
      decision: input.decision,
      reason: input.traceReason,
      durationMs: 0,
      now: input.now,
    });
  });
}

export interface HoldAfterDefinitiveErrorInput {
  row: OutboxTable;
  action: ProposedActionsTable;
  now: string;
  message: string;
  code: string;
  durationMs?: number;
  attempts?: number;
}

/**
 * A definitive adapter failure (no effect happened, e.g. NOT_FOUND / INVALID_STATE):
 * cancel the outbox entry, hold the action for manual follow-up and create a
 * blocking review task. The action is never retried blindly.
 */
export async function holdAfterDefinitiveAdapterError(
  db: Db,
  input: HoldAfterDefinitiveErrorInput,
): Promise<void> {
  const { row, action, now, message, code } = input;
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('outbox')
      .set({
        status: 'cancelled',
        attempts: input.attempts ?? row.attempts + 1,
        last_error: message,
        updated_at: now,
      })
      .where('id', '=', row.id)
      .execute();
    await trx
      .updateTable('proposed_actions')
      .set({ status: 'held', updated_at: now })
      .where('id', '=', action.id)
      .execute();
    await createReviewTask(trx, {
      caseId: row.case_id,
      actionId: action.id,
      customerId: action.customer_id,
      invoiceId: action.invoice_id,
      title: `Dispatch failed for ${row.operation} on invoice ${action.invoice_id}: manual follow-up needed`,
      reason: 'dispatch_failed',
      now,
    });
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
      output: { error: message, code },
      decision: 'held',
      reason: `Adapter rejected ${row.operation} (${code}): ${message}. No effect occurred; action held and outbox cancelled, no blind retry.`,
      durationMs: input.durationMs ?? 0,
      now,
    });
  });
  await settleCase(db, row.case_id, now);
}
