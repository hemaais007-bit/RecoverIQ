import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { BillingEffectsTable, Db, OutboxPayload, PaymentsTable } from '../db/schema.ts';
import {
  FRAUD_FAILURE_CODES,
  type ActionType,
  type InvoiceStatus,
  type MessageType,
} from '../domain/types.ts';
import { percentOfPaise } from '../domain/money.ts';
import { plusDays } from '../domain/time.ts';
import { ToolError, parseInput } from './errors.ts';

/**
 * Simulated billing adapter ("the outside world").
 *
 * There is no live Stripe connection and no real charge, email or plan change.
 * What makes this realistic is the adapter-side idempotency ledger
 * (`billing_effects`): an effect is recorded atomically with the call and a
 * repeat of the same idempotency key returns the stored result without
 * creating a second effect. Fault injection can simulate a timeout *before*
 * the effect (nothing happened) or *after* the effect (charge went through but
 * the caller never saw the response), plus lookup failures for reconciliation.
 */

export interface AdapterEffect {
  idempotencyKey: string;
  operation: ActionType;
  invoiceId: string | null;
  customerId: string | null;
  payload: unknown;
  result: Record<string, unknown>;
  createdAt: string;
}

export interface AdapterFaults {
  /** Throw TIMEOUT before or after applying the effect (after = effect exists, response lost). */
  timeoutMode?: 'before_effect' | 'after_effect';
  /** Operations the timeout applies to; omit for all operations. */
  timeoutOperations?: readonly ActionType[];
  /** Throw TIMEOUT for every lookupEffect call. */
  lookupFailure?: boolean;
  /** Throw a definitive typed error (no effect) for the listed operations. */
  declineWith?: 'CONFLICT' | 'NOT_FOUND' | 'INVALID_STATE';
  declineOperations?: readonly ActionType[];
}

export interface BillingAdapter {
  chargeRetry(key: string, payload: OutboxPayload, now: string): Promise<Record<string, unknown>>;
  sendMessage(key: string, payload: OutboxPayload, now: string): Promise<Record<string, unknown>>;
  applyDiscount(key: string, payload: OutboxPayload, now: string): Promise<Record<string, unknown>>;
  applyPause(key: string, payload: OutboxPayload, now: string): Promise<Record<string, unknown>>;
  applyDowngrade(key: string, payload: OutboxPayload, now: string): Promise<Record<string, unknown>>;
  lookupEffect(key: string): Promise<AdapterEffect | null>;
}

export interface CreateAdapterOptions {
  faults?: AdapterFaults;
}

const KeySchema = z.string().trim().min(1).max(200);

function faultApplies(operation: ActionType, faults: AdapterFaults | undefined, list: readonly ActionType[] | undefined): boolean {
  if (!faults) return false;
  if (!list || list.length === 0) return true;
  return list.includes(operation);
}

function mapEffect(row: BillingEffectsTable): AdapterEffect {
  return {
    idempotencyKey: row.idempotency_key,
    operation: row.operation,
    invoiceId: row.invoice_id,
    customerId: row.customer_id,
    payload: row.payload,
    result: (row.result ?? {}) as Record<string, unknown>,
    createdAt: row.created_at,
  };
}

export function createBillingAdapter(db: Db, options: CreateAdapterOptions = {}): BillingAdapter {
  const faults = options.faults;

  async function lookupInternal(key: string): Promise<BillingEffectsTable | undefined> {
    return db
      .selectFrom('billing_effects')
      .selectAll()
      .where('idempotency_key', '=', key)
      .executeTakeFirst();
  }

  async function run(
    key: string,
    operation: ActionType,
    payload: OutboxPayload,
    now: string,
    apply: (trx: Db) => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    const parsedKey = parseInput(KeySchema, key, 'billingAdapter.idempotencyKey');

    // Idempotency: an existing effect for this key is returned as-is, no second effect.
    const existing = await lookupInternal(parsedKey);
    if (existing) return (existing.result ?? {}) as Record<string, unknown>;

    if (
      faults?.declineWith &&
      faultApplies(operation, faults, faults.declineOperations)
    ) {
      throw new ToolError(
        faults.declineWith,
        `Simulated billing adapter rejected ${operation} (${faults.declineWith})`,
        { operation },
      );
    }
    if (faults?.timeoutMode === 'before_effect' && faultApplies(operation, faults, faults.timeoutOperations)) {
      throw new ToolError('TIMEOUT', `Simulated billing timeout before effect (${operation})`);
    }

    const result = await db.transaction().execute(async (trx) => {
      const res = await apply(trx);
      await trx
        .insertInto('billing_effects')
        .values({
          idempotency_key: parsedKey,
          operation,
          invoice_id: payload.invoiceId ?? null,
          customer_id: payload.customerId ?? null,
          payload,
          result: res,
          created_at: now,
        })
        .execute();
      return res;
    });

    if (faults?.timeoutMode === 'after_effect' && faultApplies(operation, faults, faults.timeoutOperations)) {
      throw new ToolError(
        'TIMEOUT',
        `Simulated billing timeout after effect (${operation}); the effect was applied but the response was lost`,
      );
    }
    return result;
  }

  async function chargeRetry(
    key: string,
    payload: OutboxPayload,
    now: string,
  ): Promise<Record<string, unknown>> {
    return run(key, 'retry_payment', payload, now, async (trx) => {
      const invoice = await trx
        .selectFrom('invoices')
        .selectAll()
        .where('id', '=', payload.invoiceId)
        .executeTakeFirst();
      if (!invoice) throw new ToolError('NOT_FOUND', `Invoice ${payload.invoiceId} was not found`);
      if (invoice.status === 'paid') {
        throw new ToolError('CONFLICT', `Invoice ${payload.invoiceId} is already paid`);
      }
      if (invoice.status === 'void') {
        throw new ToolError('INVALID_STATE', `Invoice ${payload.invoiceId} is void`);
      }

      const lastFailure = await trx
        .selectFrom('payments')
        .selectAll()
        .where('invoice_id', '=', invoice.id)
        .where('status', '=', 'failed')
        .orderBy('attempted_at', 'desc')
        .orderBy('id', 'desc')
        .executeTakeFirst();

      const priorCode = lastFailure?.failure_code ?? 'insufficient_funds';
      const declines =
        priorCode === 'card_declined' ||
        priorCode === 'expired_card' ||
        (FRAUD_FAILURE_CODES as readonly string[]).includes(priorCode);

      const paymentId = `pay_${randomUUID()}`;
      if (declines) {
        const failed: PaymentsTable = {
          id: paymentId,
          invoice_id: invoice.id,
          customer_id: invoice.customer_id,
          amount_paise: invoice.amount_paise,
          status: 'failed',
          source: 'retry',
          action_id: payload.actionId,
          failure_code: priorCode,
          failure_message: `Simulated card decline (${priorCode})`,
          attempted_at: now,
          created_at: now,
        };
        await trx.insertInto('payments').values(failed).execute();
        return {
          outcome: 'declined',
          simulated: true,
          paymentId,
          invoiceId: invoice.id,
          failureCode: priorCode,
          attemptedAt: now,
        };
      }

      const succeeded: PaymentsTable = {
        id: paymentId,
        invoice_id: invoice.id,
        customer_id: invoice.customer_id,
        amount_paise: invoice.amount_paise,
        status: 'succeeded',
        source: 'retry',
        action_id: payload.actionId,
        failure_code: null,
        failure_message: null,
        attempted_at: now,
        created_at: now,
      };
      await trx.insertInto('payments').values(succeeded).execute();
      await trx
        .updateTable('invoices')
        .set({ status: 'paid' as InvoiceStatus, paid_at: now })
        .where('id', '=', invoice.id)
        .where('status', '=', 'open')
        .execute();
      return {
        outcome: 'succeeded',
        simulated: true,
        paymentId,
        invoiceId: invoice.id,
        amountPaise: invoice.amount_paise,
        chargedAt: now,
      };
    });
  }

  async function sendMessage(
    key: string,
    payload: OutboxPayload,
    now: string,
  ): Promise<Record<string, unknown>> {
    return run(key, 'send_message', payload, now, async () => {
      const terms = payload.terms;
      if (terms.type !== 'send_message') {
        throw new ToolError('INVALID_STATE', 'send_message payload terms mismatch');
      }
      return {
        delivered: true,
        simulated: true,
        channel: 'email',
        messageType: terms.messageType as MessageType,
        customerId: payload.customerId,
        invoiceId: payload.invoiceId,
        deliveredAt: now,
      };
    });
  }

  async function applyDiscount(
    key: string,
    payload: OutboxPayload,
    now: string,
  ): Promise<Record<string, unknown>> {
    return run(key, 'offer_discount', payload, now, async (trx) => {
      const terms = payload.terms;
      if (terms.type !== 'offer_discount') {
        throw new ToolError('INVALID_STATE', 'offer_discount payload terms mismatch');
      }
      const invoice = await trx
        .selectFrom('invoices')
        .selectAll()
        .where('id', '=', payload.invoiceId)
        .executeTakeFirst();
      if (!invoice) throw new ToolError('NOT_FOUND', `Invoice ${payload.invoiceId} was not found`);
      return {
        applied: true,
        simulated: true,
        invoiceId: invoice.id,
        percent: terms.percent,
        discountPaise: percentOfPaise(invoice.amount_paise, terms.percent),
        appliedAt: now,
      };
    });
  }

  async function applyPause(
    key: string,
    payload: OutboxPayload,
    now: string,
  ): Promise<Record<string, unknown>> {
    return run(key, 'offer_pause', payload, now, async (trx) => {
      const terms = payload.terms;
      if (terms.type !== 'offer_pause') {
        throw new ToolError('INVALID_STATE', 'offer_pause payload terms mismatch');
      }
      const invoice = await trx
        .selectFrom('invoices')
        .selectAll()
        .where('id', '=', payload.invoiceId)
        .executeTakeFirst();
      if (!invoice) throw new ToolError('NOT_FOUND', `Invoice ${payload.invoiceId} was not found`);
      return {
        applied: true,
        simulated: true,
        invoiceId: invoice.id,
        pauseDays: terms.pauseDays,
        resumesAt: plusDays(now, terms.pauseDays),
        appliedAt: now,
      };
    });
  }

  async function applyDowngrade(
    key: string,
    payload: OutboxPayload,
    now: string,
  ): Promise<Record<string, unknown>> {
    return run(key, 'offer_downgrade', payload, now, async (trx) => {
      const terms = payload.terms;
      if (terms.type !== 'offer_downgrade') {
        throw new ToolError('INVALID_STATE', 'offer_downgrade payload terms mismatch');
      }
      const invoice = await trx
        .selectFrom('invoices')
        .selectAll()
        .where('id', '=', payload.invoiceId)
        .executeTakeFirst();
      if (!invoice) throw new ToolError('NOT_FOUND', `Invoice ${payload.invoiceId} was not found`);
      const target = await trx
        .selectFrom('plans')
        .selectAll()
        .where('id', '=', terms.toPlanId)
        .executeTakeFirst();
      if (!target) throw new ToolError('NOT_FOUND', `Plan ${terms.toPlanId} was not found`);
      return {
        applied: true,
        simulated: true,
        customerId: payload.customerId,
        fromPlanId: invoice.plan_id,
        toPlanId: target.id,
        effective: 'next_billing_cycle',
        appliedAt: now,
      };
    });
  }

  async function lookupEffect(key: string): Promise<AdapterEffect | null> {
    const parsedKey = parseInput(KeySchema, key, 'billingAdapter.lookupEffect');
    if (faults?.lookupFailure) {
      throw new ToolError('TIMEOUT', 'Simulated billing timeout while looking up idempotency key');
    }
    const row = await lookupInternal(parsedKey);
    return row ? mapEffect(row) : null;
  }

  return { chargeRetry, sendMessage, applyDiscount, applyPause, applyDowngrade, lookupEffect };
}
