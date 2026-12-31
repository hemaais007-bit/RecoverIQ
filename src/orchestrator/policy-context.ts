import type { Db, ProposedActionsTable } from '../db/schema.ts';
import type {
  PolicyAction,
  PolicyApprovalGrant,
  PolicyContext,
  PolicyOutreach,
} from '../domain/policy/kernel.ts';
import type { ActionTerms } from '../domain/policy/terms.ts';
import type { ApprovalTaskReason } from '../domain/types.ts';

/**
 * Builds the pure policy-kernel context from database rows. The kernel never
 * touches the database or the real clock: callers pass the injected simulated
 * `now` and this module only maps rows.
 */

export function mapPolicyAction(row: ProposedActionsTable): PolicyAction {
  return {
    id: row.id,
    customerId: row.customer_id,
    invoiceId: row.invoice_id,
    type: row.type,
    status: row.status,
    terms: row.terms,
    idempotencyKey: row.idempotency_key,
    createdAt: row.created_at,
  };
}

export interface LoadPolicyContextInput {
  customerId: string;
  invoiceId: string;
  now: string;
}

export async function loadPolicyContext(
  db: Db,
  input: LoadPolicyContextInput,
): Promise<PolicyContext> {
  const { customerId, invoiceId, now } = input;

  const customerRow = await db
    .selectFrom('customers')
    .selectAll()
    .where('id', '=', customerId)
    .executeTakeFirst();
  const invoiceRow = await db
    .selectFrom('invoices')
    .selectAll()
    .where('id', '=', invoiceId)
    .executeTakeFirst();
  const paymentRows = await db
    .selectFrom('payments')
    .selectAll()
    .where('invoice_id', '=', invoiceId)
    .orderBy('attempted_at', 'asc')
    .orderBy('id', 'asc')
    .execute();
  const planRows = await db.selectFrom('plans').selectAll().orderBy('id', 'asc').execute();
  const actionRows = await db
    .selectFrom('proposed_actions')
    .selectAll()
    .where('customer_id', '=', customerId)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .execute();

  const outboxRows = await db
    .selectFrom('outbox')
    .selectAll()
    .where('operation', '=', 'send_message')
    .where('status', '=', 'dispatched')
    .execute();
  const outreach: PolicyOutreach[] = [];
  for (const row of outboxRows) {
    const payload = row.payload;
    if (!payload || typeof payload !== 'object') continue;
    if (payload.customerId !== customerId) continue;
    const terms = payload.terms as ActionTerms | undefined;
    outreach.push({
      actionId: row.action_id,
      customerId,
      messageType: terms && terms.type === 'send_message' ? terms.messageType : 'unknown',
      sentAt: row.dispatched_at ?? row.created_at,
    });
  }

  const approvalRows = await db
    .selectFrom('approvals')
    .innerJoin('proposed_actions', 'proposed_actions.id', 'approvals.action_id')
    .selectAll('approvals')
    .where('proposed_actions.customer_id', '=', customerId)
    .execute();
  const approvals: PolicyApprovalGrant[] = approvalRows.map((row) => ({
    id: row.id,
    actionId: row.action_id,
    idempotencyKey: row.idempotency_key,
    termsHash: row.terms_hash,
    scope: row.scope,
    decision: row.decision,
  }));

  return {
    now,
    customer: customerRow
      ? { id: customerRow.id, name: customerRow.name, email: customerRow.email }
      : null,
    invoice: invoiceRow
      ? {
          id: invoiceRow.id,
          customerId: invoiceRow.customer_id,
          planId: invoiceRow.plan_id,
          amountPaise: invoiceRow.amount_paise,
          currency: invoiceRow.currency,
          status: invoiceRow.status,
          paidAt: invoiceRow.paid_at,
          dueAt: invoiceRow.due_at,
        }
      : null,
    payments: paymentRows.map((row) => ({
      id: row.id,
      invoiceId: row.invoice_id,
      status: row.status,
      failureCode: row.failure_code,
      attemptedAt: row.attempted_at,
    })),
    plans: planRows.map((row) => ({ id: row.id, name: row.name, pricePaise: row.price_paise })),
    actions: actionRows.map(mapPolicyAction),
    outreach,
    approvals,
  };
}

export type { ApprovalTaskReason };
