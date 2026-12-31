import { z } from 'zod';
import type {
  CustomersTable,
  Db,
  InvoicesTable,
  PaymentsTable,
  PlansTable,
  ProposedActionsTable,
} from '../db/schema.ts';
import type { ActionTerms } from '../domain/policy/terms.ts';
import type { ActionStatus, ActionType } from '../domain/types.ts';
import { COUNTED_ACTION_STATUSES, MESSAGE_TYPES, type MessageType } from '../domain/types.ts';
import { ToolError, parseInput } from './errors.ts';

/**
 * Stripe-shaped read tools. All of them are read-only, validate their input
 * with Zod and return deterministic data from our own database (no live
 * Stripe calls, no network). A fault toggle can make the billing read
 * (payment history) time out to exercise the "billing timeout" scenario.
 */

export interface ReadFaults {
  /** When true, payment history reads fail with a TIMEOUT ToolError. */
  billingReadTimeout?: boolean;
}

export interface ReadToolOptions {
  faults?: ReadFaults;
}

export interface OutreachMessage {
  outboxId: string;
  actionId: string;
  invoiceId: string;
  messageType: MessageType;
  body: string;
  sentAt: string;
  idempotencyKey: string;
}

export interface ConcessionRecord {
  actionId: string;
  caseId: string;
  invoiceId: string;
  type: ActionType;
  terms: ActionTerms;
  status: string;
  source: string;
  createdAt: string;
}

const IdSchema = z.object({ id: z.string().trim().min(1).max(80) });
const CustomerIdSchema = z.object({ customerId: z.string().trim().min(1).max(80) });
const PaymentsQuerySchema = z.object({
  customerId: z.string().trim().min(1).max(80),
  invoiceId: z.string().trim().min(1).max(80).optional(),
});
const PlansQuerySchema = z.object({}).strict().optional();

export async function getCustomer(
  db: Db,
  input: { customerId: string },
  _options: ReadToolOptions = {},
): Promise<CustomersTable> {
  const { customerId } = parseInput(CustomerIdSchema, input, 'getCustomer');
  const row = await db
    .selectFrom('customers')
    .selectAll()
    .where('id', '=', customerId)
    .executeTakeFirst();
  if (!row) throw new ToolError('NOT_FOUND', `Customer ${customerId} was not found`);
  return row;
}

export async function getInvoice(
  db: Db,
  input: { id: string },
  _options: ReadToolOptions = {},
): Promise<InvoicesTable> {
  const { id } = parseInput(IdSchema, input, 'getInvoice');
  const row = await db.selectFrom('invoices').selectAll().where('id', '=', id).executeTakeFirst();
  if (!row) throw new ToolError('NOT_FOUND', `Invoice ${id} was not found`);
  return row;
}

export async function getPaymentHistory(
  db: Db,
  input: { customerId: string; invoiceId?: string },
  options: ReadToolOptions = {},
): Promise<{ payments: PaymentsTable[]; source: 'billing_adapter' }> {
  const { customerId, invoiceId } = parseInput(PaymentsQuerySchema, input, 'getPaymentHistory');
  if (options.faults?.billingReadTimeout) {
    throw new ToolError(
      'TIMEOUT',
      'Billing adapter read timed out while fetching payment history',
    );
  }
  const customer = await db
    .selectFrom('customers')
    .select('id')
    .where('id', '=', customerId)
    .executeTakeFirst();
  if (!customer) throw new ToolError('NOT_FOUND', `Customer ${customerId} was not found`);

  let query = db.selectFrom('payments').selectAll().where('customer_id', '=', customerId);
  if (invoiceId !== undefined) query = query.where('invoice_id', '=', invoiceId);
  const payments = await query.orderBy('attempted_at', 'desc').orderBy('id', 'asc').execute();
  return { payments, source: 'billing_adapter' };
}

export async function getOutreach(
  db: Db,
  input: { customerId: string },
  _options: ReadToolOptions = {},
): Promise<{ messages: OutreachMessage[] }> {
  const { customerId } = parseInput(CustomerIdSchema, input, 'getOutreach');
  const rows = await db
    .selectFrom('outbox')
    .selectAll()
    .where('operation', '=', 'send_message')
    .where('status', '=', 'dispatched')
    .orderBy('dispatched_at', 'asc')
    .orderBy('id', 'asc')
    .execute();

  const messages: OutreachMessage[] = [];
  for (const row of rows) {
    const payload = row.payload;
    if (!payload || typeof payload !== 'object') continue;
    if (payload.customerId !== customerId) continue;
    const message = payload.message as { messageType?: unknown; body?: unknown } | undefined;
    const messageType = message?.messageType;
    const body = message?.body;
    if (typeof messageType !== 'string' || !(MESSAGE_TYPES as readonly string[]).includes(messageType)) {
      continue;
    }
    if (typeof body !== 'string') continue;
    messages.push({
      outboxId: row.id,
      actionId: row.action_id,
      invoiceId: payload.invoiceId,
      messageType: messageType as MessageType,
      body,
      sentAt: row.dispatched_at ?? row.created_at,
      idempotencyKey: row.idempotency_key,
    });
  }
  return { messages };
}

async function selectConcessionHistory(
  db: Db,
  customerId: string,
  types: readonly ActionType[],
): Promise<ConcessionRecord[]> {
  const rows = await db
    .selectFrom('proposed_actions')
    .selectAll()
    .where('customer_id', '=', customerId)
    .where('type', 'in', types as ActionType[])
    .where('status', 'in', [...COUNTED_ACTION_STATUSES] as ActionStatus[])
    .orderBy('created_at', 'desc')
    .orderBy('id', 'asc')
    .execute();
  return rows.map((row) => ({
    actionId: row.id,
    caseId: row.case_id,
    invoiceId: row.invoice_id,
    type: row.type,
    terms: row.terms,
    status: row.status,
    source: row.source,
    createdAt: row.created_at,
  }));
}

/** Discounts that were granted or are still live for this customer (12-month limit context). */
export async function getDiscountHistory(
  db: Db,
  input: { customerId: string },
  _options: ReadToolOptions = {},
): Promise<{ discounts: ConcessionRecord[] }> {
  const { customerId } = parseInput(CustomerIdSchema, input, 'getDiscountHistory');
  await getCustomer(db, { customerId }, _options);
  const discounts = await selectConcessionHistory(db, customerId, ['offer_discount']);
  return { discounts };
}

/** Pauses and downgrades for this customer (plan change history). */
export async function getPlanChangeHistory(
  db: Db,
  input: { customerId: string },
  _options: ReadToolOptions = {},
): Promise<{ changes: ConcessionRecord[] }> {
  const { customerId } = parseInput(CustomerIdSchema, input, 'getPlanChangeHistory');
  await getCustomer(db, { customerId }, _options);
  const changes = await selectConcessionHistory(db, customerId, ['offer_pause', 'offer_downgrade']);
  return { changes };
}

export async function getPlans(
  db: Db,
  input: Record<string, never> = {},
  _options: ReadToolOptions = {},
): Promise<{ plans: PlansTable[] }> {
  parseInput(PlansQuerySchema, input, 'getPlans');
  const plans = await db.selectFrom('plans').selectAll().orderBy('price_paise', 'asc').execute();
  return { plans };
}

/** Internal helper: every proposed action for a customer (all statuses, all cases). */
export async function getCustomerActions(
  db: Db,
  input: { customerId: string },
): Promise<ProposedActionsTable[]> {
  const { customerId } = parseInput(CustomerIdSchema, input, 'getCustomerActions');
  return db
    .selectFrom('proposed_actions')
    .selectAll()
    .where('customer_id', '=', customerId)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .execute();
}
