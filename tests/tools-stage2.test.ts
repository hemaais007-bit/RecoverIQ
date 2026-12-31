import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SIM_START } from '../src/domain/scenarios.ts';
import { formatPaise } from '../src/domain/money.ts';
import {
  FORBIDDEN_CUSTOMER_WORDS,
  renderCustomerMessage,
} from '../src/domain/customer-text.ts';
import {
  getCustomer,
  getDiscountHistory,
  getInvoice,
  getOutreach,
  getPaymentHistory,
  getPlanChangeHistory,
  getPlans,
} from '../src/tools/read-tools.ts';
import {
  prepareDiscount,
  prepareDowngrade,
  prepareMessage,
  prepareNoAction,
  preparePause,
  prepareRetry,
  prepareReviewTask,
} from '../src/tools/write-tools.ts';
import { createBillingAdapter } from '../src/tools/billing-adapter.ts';
import { ToolError } from '../src/tools/errors.ts';
import { createSeededDb, insertOpenCase } from './helpers/stage2.ts';

async function rejectsWithCode(
  promise: Promise<unknown> | (() => unknown),
  code: string,
): Promise<ToolError> {
  try {
    await (typeof promise === 'function' ? promise() : promise);
  } catch (error) {
    assert.ok(error instanceof ToolError, `expected ToolError, got ${String(error)}`);
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`expected ToolError ${code}`);
}

describe('read tools (Stripe-shaped, deterministic, Zod-validated)', () => {
  it('reads customers, invoices, payments, plans and histories from seeded data', async () => {
    const { db, close } = await createSeededDb();
    try {
      const customer = await getCustomer(db, { customerId: 'cus_arjun_mehta' });
      assert.equal(customer.name, 'Arjun Mehta');

      const invoice = await getInvoice(db, { id: 'inv_s1_1001' });
      assert.equal(invoice.status, 'open');
      assert.equal(invoice.amount_paise, 149900);

      const payments = await getPaymentHistory(db, { customerId: 'cus_arjun_mehta' });
      assert.ok(payments.payments.length >= 2);
      assert.ok(payments.payments.some((payment) => payment.status === 'succeeded'));
      assert.ok(payments.payments.some((payment) => payment.status === 'failed'));
      const invoicePayments = await getPaymentHistory(db, { customerId: 'cus_arjun_mehta', invoiceId: 'inv_s1_1001' });
      assert.ok(invoicePayments.payments.every((payment) => payment.invoice_id === 'inv_s1_1001'));
      assert.ok(invoicePayments.payments.some((payment) => payment.failure_code === 'insufficient_funds'));

      const plans = await getPlans(db);
      assert.deepEqual(plans.plans.map((plan) => plan.id), ['plan_starter', 'plan_growth', 'plan_scale', 'plan_enterprise']);
      for (let i = 1; i < plans.plans.length; i += 1) {
        assert.ok((plans.plans[i]?.price_paise ?? 0) >= (plans.plans[i - 1]?.price_paise ?? 0));
      }

      const outreach = await getOutreach(db, { customerId: 'cus_arjun_mehta' });
      assert.deepEqual(outreach.messages, []);
    } finally {
      await close();
    }
  });

  it('returns discount and plan-change history for the seeded customer', async () => {
    const { db, close } = await createSeededDb();
    try {
      const discounts = await getDiscountHistory(db, { customerId: 'cus_rohan_verma' });
      assert.equal(discounts.discounts.length, 1);
      assert.equal(discounts.discounts[0]?.type, 'offer_discount');
      assert.equal(discounts.discounts[0]?.status, 'committed');
      const changes = await getPlanChangeHistory(db, { customerId: 'cus_rohan_verma' });
      assert.deepEqual(changes.changes, []);
    } finally {
      await close();
    }
  });

  it('throws typed NOT_FOUND and INVALID_STATE errors and TIMEOUT under the billing fault', async () => {
    const { db, close } = await createSeededDb();
    try {
      await rejectsWithCode(getCustomer(db, { customerId: 'cus_missing' }), 'NOT_FOUND');
      await rejectsWithCode(getInvoice(db, { id: 'inv_missing' }), 'NOT_FOUND');
      await rejectsWithCode(getPaymentHistory(db, { customerId: 'cus_missing' }), 'NOT_FOUND');
      await rejectsWithCode(getCustomer(db, { customerId: '' }), 'INVALID_STATE');
      await rejectsWithCode(getInvoice(db, { id: 42 } as unknown as { id: string }), 'INVALID_STATE');
      await rejectsWithCode(
        getPaymentHistory(db, { customerId: 'cus_arjun_mehta' }, { faults: { billingReadTimeout: true } }),
        'TIMEOUT',
      );
      // Other reads are unaffected by the payment-history fault.
      const customer = await getCustomer(db, { customerId: 'cus_arjun_mehta' }, { faults: { billingReadTimeout: true } });
      assert.equal(customer.id, 'cus_arjun_mehta');
    } finally {
      await close();
    }
  });
});

describe('write tools prepare PENDING actions only', () => {
  it('creates a pending action per type with an idempotency key, and never touches billing', async () => {
    const { db, close } = await createSeededDb();
    try {
      const caseId = await insertOpenCase(db, { customerId: 'cus_arjun_mehta', invoiceId: 'inv_s1_1001' });
      const common = {
        caseId,
        round: 1,
        reason: 'test reason',
        evidenceIds: ['E3'],
        source: 'mock' as const,
        now: SIM_START,
      };
      const retry = await prepareRetry(db, {
        ...common,
        actionId: 'act_tool_retry',
        terms: { type: 'retry_payment', retryAt: '2027-01-02T10:00:00.000Z' },
      });
      assert.equal(retry.status, 'pending');
      assert.equal(retry.idempotency_key, 'idem:act_tool_retry');
      assert.equal(retry.customer_id, 'cus_arjun_mehta');
      assert.equal(retry.invoice_id, 'inv_s1_1001');

      const message = await prepareMessage(db, {
        ...common,
        terms: { type: 'send_message', messageType: 'payment_reminder' },
      });
      const discount = await prepareDiscount(db, { ...common, terms: { type: 'offer_discount', percent: 10 } });
      const pause = await preparePause(db, { ...common, terms: { type: 'offer_pause', pauseDays: 14 } });
      const downgrade = await prepareDowngrade(db, { ...common, terms: { type: 'offer_downgrade', toPlanId: 'plan_starter' } });
      const review = await prepareReviewTask(db, { ...common, terms: { type: 'human_review' } });
      const noAction = await prepareNoAction(db, { ...common, terms: { type: 'no_action' } });
      for (const action of [message, discount, pause, downgrade, review, noAction]) {
        assert.equal(action.status, 'pending');
        assert.equal(action.case_id, caseId);
        assert.equal(action.idempotency_key, `idem:${action.id}`);
      }
      // No financial effect, no outbox rows, no messages.
      assert.equal((await db.selectFrom('outbox').selectAll().execute()).length, 1); // only the seeded historical row
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 0);
      assert.equal((await db.selectFrom('human_review_tasks').selectAll().execute()).length, 0);
    } finally {
      await close();
    }
  });

  it('rejects invalid input, missing cases, closed cases and duplicate action ids', async () => {
    const { db, close } = await createSeededDb();
    try {
      const caseId = await insertOpenCase(db, { customerId: 'cus_arjun_mehta', invoiceId: 'inv_s1_1001' });
      const common = {
        caseId,
        round: 1,
        reason: 'test reason',
        evidenceIds: ['E3'],
        source: 'mock' as const,
        now: SIM_START,
      };
      await rejectsWithCode(
        prepareDiscount(db, { ...common, terms: { type: 'offer_discount', percent: 'ten' } } as unknown as Parameters<typeof prepareDiscount>[1]),
        'INVALID_STATE',
      );
      await rejectsWithCode(
        prepareRetry(db, { ...common, terms: { type: 'send_message', messageType: 'payment_reminder' } } as unknown as Parameters<typeof prepareRetry>[1]),
        'INVALID_STATE',
      );
      await rejectsWithCode(
        prepareRetry(db, { ...common, caseId: 'case_missing', terms: { type: 'retry_payment', retryAt: '2027-01-02T10:00:00.000Z' } }),
        'NOT_FOUND',
      );
      await rejectsWithCode(
        prepareRetry(db, { ...common, evidenceIds: [], terms: { type: 'retry_payment', retryAt: '2027-01-02T10:00:00.000Z' } }),
        'INVALID_STATE',
      );

      await prepareRetry(db, {
        ...common,
        actionId: 'act_dup_tool',
        terms: { type: 'retry_payment', retryAt: '2027-01-02T10:00:00.000Z' },
      });
      await rejectsWithCode(
        prepareRetry(db, {
          ...common,
          actionId: 'act_dup_tool',
          terms: { type: 'retry_payment', retryAt: '2027-01-02T10:00:00.000Z' },
        }),
        'CONFLICT',
      );

      await db.updateTable('cases').set({ status: 'closed' }).where('id', '=', caseId).execute();
      await rejectsWithCode(
        prepareMessage(db, { ...common, terms: { type: 'send_message', messageType: 'payment_reminder' } }),
        'CONFLICT',
      );
    } finally {
      await close();
    }
  });
});

describe('customer text templates (code-owned)', () => {
  it('renders all four allowed message types from database values only', () => {
    const values = {
      customerName: 'Priya Sharma',
      planName: 'Scale',
      invoiceId: 'inv_s2_2001',
      amountPaise: 499900,
    };
    for (const messageType of ['payment_reminder', 'card_update_request', 'discount_offer', 'plan_change_offer'] as const) {
      const rendered = renderCustomerMessage(messageType, values);
      assert.equal(rendered.messageType, messageType);
      assert.ok(rendered.body.includes('Priya Sharma'));
      assert.ok(rendered.body.includes('inv_s2_2001'));
      assert.ok(rendered.body.includes(formatPaise(499900)));
      for (const word of FORBIDDEN_CUSTOMER_WORDS) {
        assert.equal(
          rendered.body.toLowerCase().includes(word),
          false,
          `${messageType} must never contain "${word}"`,
        );
      }
    }
  });

  it('the card update request never mentions theft or fraud and asks only to update the card', () => {
    const rendered = renderCustomerMessage('card_update_request', {
      customerName: 'Priya Sharma',
      planName: 'Scale',
      invoiceId: 'inv_s2_2001',
      amountPaise: 499900,
    });
    assert.match(rendered.body, /update the card on file/i);
    assert.doesNotMatch(rendered.body, /stolen|lost|theft|fraud/i);
  });
});

describe('simulated billing adapter (idempotency ledger + fault injection)', () => {
  it('charges a retry successfully once, updates the invoice and payment, and is idempotent per key', async () => {
    const { db, close } = await createSeededDb();
    try {
      const adapter = createBillingAdapter(db);
      const payload = {
        actionId: 'act_x',
        caseId: 'case_x',
        customerId: 'cus_arjun_mehta',
        invoiceId: 'inv_s1_1001',
        terms: { type: 'retry_payment' as const, retryAt: SIM_START },
      };
      const paymentsBefore = (await db.selectFrom('payments').selectAll().where('invoice_id', '=', 'inv_s1_1001').execute()).length;
      const first = await adapter.chargeRetry('idem:act_x', payload, SIM_START);
      assert.equal(first.outcome, 'succeeded');
      assert.equal(first.simulated, true);
      const invoice = await getInvoice(db, { id: 'inv_s1_1001' });
      assert.equal(invoice.status, 'paid');
      assert.equal(invoice.paid_at, SIM_START);
      const paymentsAfter = await db.selectFrom('payments').selectAll().where('invoice_id', '=', 'inv_s1_1001').execute();
      assert.equal(paymentsAfter.length, paymentsBefore + 1);

      // Same key -> same result, no second effect, even if the invoice is already paid.
      const second = await adapter.chargeRetry('idem:act_x', payload, plusDaysString(SIM_START, 3));
      assert.deepEqual(second, first);
      const paymentsAfterSecond = await db.selectFrom('payments').selectAll().where('invoice_id', '=', 'inv_s1_1001').execute();
      assert.equal(paymentsAfterSecond.length, paymentsBefore + 1);
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 1);

      // A different key on the now-paid invoice is a definitive CONFLICT with no effect.
      await rejectsWithCode(adapter.chargeRetry('idem:act_other', payload, SIM_START), 'CONFLICT');
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 1);

      const effect = await adapter.lookupEffect('idem:act_x');
      assert.equal(effect?.operation, 'retry_payment');
      assert.equal(effect?.result.outcome, 'succeeded');
      assert.equal(await adapter.lookupEffect('idem:missing'), null);
    } finally {
      await close();
    }
  });

  it('declines a retry on a card_declined invoice without marking it paid', async () => {
    const { db, close } = await createSeededDb();
    try {
      const adapter = createBillingAdapter(db);
      const payload = {
        actionId: 'act_decline',
        caseId: 'case_decline',
        customerId: 'cus_rohan_verma',
        invoiceId: 'inv_s4_4001',
        terms: { type: 'retry_payment' as const, retryAt: SIM_START },
      };
      const result = await adapter.chargeRetry('idem:act_decline', payload, SIM_START);
      assert.equal(result.outcome, 'declined');
      assert.equal(result.failureCode, 'card_declined');
      const invoice = await getInvoice(db, { id: 'inv_s4_4001' });
      assert.equal(invoice.status, 'open');
      const failed = await db
        .selectFrom('payments')
        .selectAll()
        .where('invoice_id', '=', 'inv_s4_4001')
        .where('status', '=', 'failed')
        .execute();
      assert.equal(failed.length, 2);
    } finally {
      await close();
    }
  });

  it('injects timeout before the effect, timeout after the effect and lookup failures', async () => {
    const { db, close } = await createSeededDb();
    try {
      const payload = {
        actionId: 'act_fault',
        caseId: 'case_fault',
        customerId: 'cus_arjun_mehta',
        invoiceId: 'inv_s1_1001',
        terms: { type: 'retry_payment' as const, retryAt: SIM_START },
      };

      // Timeout BEFORE effect: nothing happened.
      const before = createBillingAdapter(db, { faults: { timeoutMode: 'before_effect' } });
      await rejectsWithCode(before.chargeRetry('idem:before', payload, SIM_START), 'TIMEOUT');
      assert.equal((await db.selectFrom('billing_effects').selectAll().where('idempotency_key', '=', 'idem:before').execute()).length, 0);
      assert.equal((await getInvoice(db, { id: 'inv_s1_1001' })).status, 'open');

      // Timeout AFTER effect: the effect exists even though the caller saw TIMEOUT.
      const after = createBillingAdapter(db, { faults: { timeoutMode: 'after_effect' } });
      await rejectsWithCode(after.chargeRetry('idem:after', payload, SIM_START), 'TIMEOUT');
      const effectRow = await db.selectFrom('billing_effects').selectAll().where('idempotency_key', '=', 'idem:after').executeTakeFirst();
      assert.ok(effectRow);
      assert.equal((await getInvoice(db, { id: 'inv_s1_1001' })).status, 'paid');
      const paymentsForInvoice = await db.selectFrom('payments').selectAll().where('invoice_id', '=', 'inv_s1_1001').execute();
      const paymentsSnapshot = paymentsForInvoice.length;

      // A repeat with the same key returns the stored effect without a second charge (no throw).
      const repeated = await after.chargeRetry('idem:after', payload, SIM_START);
      assert.equal(repeated.outcome, 'succeeded');
      assert.equal((await db.selectFrom('payments').selectAll().where('invoice_id', '=', 'inv_s1_1001').execute()).length, paymentsSnapshot);

      // Lookup failure.
      const blind = createBillingAdapter(db, { faults: { lookupFailure: true } });
      await rejectsWithCode(blind.lookupEffect('idem:after'), 'TIMEOUT');
      const healthy = createBillingAdapter(db);
      assert.ok(await healthy.lookupEffect('idem:after'));

      // Definitive decline fault (no effect).
      const declining = createBillingAdapter(db, { faults: { declineWith: 'INVALID_STATE', declineOperations: ['send_message'] } });
      await rejectsWithCode(
        declining.sendMessage('idem:declined_msg', { ...payload, terms: { type: 'send_message', messageType: 'payment_reminder' } }, SIM_START),
        'INVALID_STATE',
      );
      assert.equal(await healthy.lookupEffect('idem:declined_msg'), null);
    } finally {
      await close();
    }
  });

  it('applies discount, pause and downgrade effects once per key', async () => {
    const { db, close } = await createSeededDb();
    try {
      const adapter = createBillingAdapter(db);
      const base = {
        actionId: 'act_offer',
        caseId: 'case_offer',
        customerId: 'cus_priya_sharma',
        invoiceId: 'inv_s2_2001',
      };
      const discount = await adapter.applyDiscount(
        'idem:offer_discount',
        { ...base, terms: { type: 'offer_discount', percent: 10 } },
        SIM_START,
      );
      assert.equal(discount.applied, true);
      assert.equal(discount.discountPaise, 49990);
      assert.deepEqual(
        await adapter.applyDiscount('idem:offer_discount', { ...base, terms: { type: 'offer_discount', percent: 10 } }, SIM_START),
        discount,
      );

      const pause = await adapter.applyPause(
        'idem:offer_pause',
        { ...base, terms: { type: 'offer_pause', pauseDays: 14 } },
        SIM_START,
      );
      assert.equal(pause.applied, true);
      assert.equal(pause.resumesAt, plusDaysString(SIM_START, 14));

      const downgrade = await adapter.applyDowngrade(
        'idem:offer_downgrade',
        { ...base, terms: { type: 'offer_downgrade', toPlanId: 'plan_growth' } },
        SIM_START,
      );
      assert.equal(downgrade.toPlanId, 'plan_growth');
      assert.equal(downgrade.fromPlanId, 'plan_scale');

      const message = await adapter.sendMessage(
        'idem:send_message',
        { ...base, terms: { type: 'send_message', messageType: 'card_update_request' } },
        SIM_START,
      );
      assert.equal(message.delivered, true);
      assert.equal(message.messageType, 'card_update_request');
      assert.equal((await db.selectFrom('billing_effects').selectAll().execute()).length, 4);
    } finally {
      await close();
    }
  });
});

function plusDaysString(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * 24 * 60 * 60 * 1000).toISOString();
}
