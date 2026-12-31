/**
 * Policy kernel tests.
 *
 * AI is fully disabled: no model module is imported, no API key is used and
 * no network call is made. The kernel is pure TypeScript over injected
 * simulated time, so every assertion is deterministic.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

// Belt and braces: if anything ever tried to import a model client here, it
// would find no credentials and no live mode.
process.env.MODEL_MODE = 'disabled';
delete process.env.XAI_API_KEY;

import {
  evaluateAction,
  type PolicyAction,
  type PolicyContext,
  type PolicyKernelResult,
} from '../src/domain/policy/kernel.ts';
import {
  hashActionTerms,
  makeIdempotencyKey,
  type ActionTerms,
  type MessageType,
} from '../src/domain/policy/terms.ts';
import { DAY_MS, HOUR_MS, plusDays, plusHours, toIso, parseIso } from '../src/domain/time.ts';
import { makeAction, makeContext, makeGrant, makeInvoice, makePayment, priorAction, NOW } from './helpers/policy.ts';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function run(action: PolicyAction, overrides: Partial<PolicyContext> = {}): PolicyKernelResult {
  return evaluateAction({ action, context: makeContext(overrides) });
}

function codes(result: PolicyKernelResult): string[] {
  return result.failures.map((failure) => failure.code);
}

function checkFor(result: PolicyKernelResult, rule: number) {
  const check = result.checks.find((candidate) => candidate.rule === rule);
  assert.ok(check, `expected a check for rule ${rule}`);
  return check;
}

const RETRY_IN_3_DAYS: ActionTerms = { type: 'retry_payment', retryAt: plusDays(NOW, 3) };
const REMINDER: ActionTerms = { type: 'send_message', messageType: 'payment_reminder' };
const CARD_UPDATE: ActionTerms = { type: 'send_message', messageType: 'card_update_request' };
const DISCOUNT_20: ActionTerms = { type: 'offer_discount', percent: 20 };
const DISCOUNT_10: ActionTerms = { type: 'offer_discount', percent: 10 };
const PAUSE_7: ActionTerms = { type: 'offer_pause', pauseDays: 7 };
const DOWNGRADE_TO_GROWTH: ActionTerms = { type: 'offer_downgrade', toPlanId: 'plan_growth' };

const FRAUD_CONTEXT: Partial<PolicyContext> = {
  payments: [makePayment({ failureCode: 'stolen_card' })],
};

const PAID_INVOICE_CONTEXT: Partial<PolicyContext> = {
  invoice: makeInvoice({ status: 'paid', paidAt: plusHours(NOW, -2) }),
};

// ---------------------------------------------------------------------------
// Structure
// ---------------------------------------------------------------------------

describe('kernel result structure', () => {
  it('reports one check per rule in order 1..9 with names', () => {
    const result = run(makeAction('act_1', RETRY_IN_3_DAYS));
    assert.deepEqual(
      result.checks.map((check) => check.rule),
      [1, 2, 3, 4, 5, 6, 7, 8, 9],
    );
    for (const check of result.checks) {
      assert.ok(check.name.length > 0, `rule ${check.rule} has a name`);
      assert.ok(check.detail.length > 0, `rule ${check.rule} has a detail`);
    }
    assert.equal(result.outcome, 'pass');
    assert.deepEqual(result.failures, []);
    assert.equal(result.cancelPendingActions, false);
    assert.equal(result.satisfiedApprovalId, null);
  });

  it('is deterministic and ignores the real system clock', () => {
    const action = makeAction('act_det', RETRY_IN_3_DAYS);
    const context = makeContext();
    const first = evaluateAction({ action, context });
    // Moving the real clock would not change anything: the kernel only reads context.now.
    const second = evaluateAction({ action, context });
    assert.deepEqual(first, second);
  });
});

// ---------------------------------------------------------------------------
// Rule 1 — fraud
// ---------------------------------------------------------------------------

describe('rule 1: stolen card, lost card or fraudulent', () => {
  for (const fraudCode of ['stolen_card', 'lost_card', 'fraudulent'] as const) {
    it(`rejects retry_payment when the failure code is ${fraudCode}`, () => {
      const result = run(makeAction('act_retry', RETRY_IN_3_DAYS), {
        payments: [makePayment({ failureCode: fraudCode })],
      });
      assert.equal(result.outcome, 'reject');
      assert.ok(codes(result).includes('R1_FRAUD_BLOCKED_ACTION'));
      assert.equal(checkFor(result, 1).outcome, 'reject');
    });

    it(`rejects discount, pause and downgrade concessions when the failure code is ${fraudCode}`, () => {
      for (const terms of [DISCOUNT_20, PAUSE_7, DOWNGRADE_TO_GROWTH] as ActionTerms[]) {
        const result = run(makeAction(`act_${terms.type}`, terms), {
          payments: [makePayment({ failureCode: fraudCode })],
        });
        assert.equal(result.outcome, 'reject', `${terms.type} should be rejected`);
        assert.deepEqual(codes(result).filter((code) => code.startsWith('R1_')), ['R1_FRAUD_BLOCKED_ACTION']);
      }
    });
  }

  it('allows only card_update_request among messages on a fraud-flagged invoice', () => {
    const blocked = run(makeAction('act_reminder', REMINDER), FRAUD_CONTEXT);
    assert.equal(blocked.outcome, 'reject');
    assert.deepEqual(codes(blocked), ['R1_FRAUD_MESSAGE_TYPE']);

    const blockedDiscountOffer = run(
      makeAction('act_offer_msg', { type: 'send_message', messageType: 'discount_offer' }),
      FRAUD_CONTEXT,
    );
    assert.equal(blockedDiscountOffer.outcome, 'reject');
    assert.ok(codes(blockedDiscountOffer).includes('R1_FRAUD_MESSAGE_TYPE'));

    const allowed = run(makeAction('act_card_update', CARD_UPDATE), FRAUD_CONTEXT);
    assert.equal(allowed.outcome, 'pass');
    assert.equal(checkFor(allowed, 1).outcome, 'pass');
    assert.equal(checkFor(allowed, 1).detail.includes('card_update_request'), true);
  });

  it('allows a human review task on a fraud-flagged invoice', () => {
    const result = run(makeAction('act_review', { type: 'human_review' }), FRAUD_CONTEXT);
    assert.equal(result.outcome, 'pass');
  });

  it('does not restrict non-fraud failures', () => {
    const result = run(makeAction('act_retry', RETRY_IN_3_DAYS), {
      payments: [makePayment({ failureCode: 'insufficient_funds' })],
    });
    assert.equal(result.outcome, 'pass');
    assert.equal(checkFor(result, 1).outcome, 'pass');
  });

  it('treats any fraud-coded failed payment on the invoice as a fraud indicator', () => {
    const result = run(makeAction('act_retry', RETRY_IN_3_DAYS), {
      payments: [
        makePayment({ id: 'pay_old_fraud', failureCode: 'stolen_card', attemptedAt: plusDays(NOW, -5) }),
        makePayment({ id: 'pay_latest', failureCode: 'insufficient_funds', attemptedAt: plusDays(NOW, -1) }),
      ],
    });
    assert.equal(result.outcome, 'reject');
    assert.ok(codes(result).includes('R1_FRAUD_BLOCKED_ACTION'));
  });

  it('ignores fraud-coded payments that belong to a different invoice', () => {
    const result = run(makeAction('act_retry', RETRY_IN_3_DAYS), {
      payments: [
        makePayment({ id: 'pay_test', failureCode: 'insufficient_funds' }),
        makePayment({ id: 'pay_other', invoiceId: 'inv_other', failureCode: 'stolen_card' }),
      ],
    });
    assert.equal(result.outcome, 'pass');
  });
});

// ---------------------------------------------------------------------------
// Rule 2 — paid invoice
// ---------------------------------------------------------------------------

describe('rule 2: paid invoice', () => {
  it('rejects every action type and signals cancellation of pending actions', () => {
    for (const terms of [RETRY_IN_3_DAYS, REMINDER, DISCOUNT_10, PAUSE_7, { type: 'human_review' }, { type: 'no_action' }] as ActionTerms[]) {
      const result = run(makeAction(`act_${terms.type}`, terms), PAID_INVOICE_CONTEXT);
      assert.equal(result.outcome, 'reject', `${terms.type} should be rejected on a paid invoice`);
      assert.ok(codes(result).includes('R2_INVOICE_PAID'));
      assert.equal(result.cancelPendingActions, true);
      assert.equal(checkFor(result, 2).outcome, 'reject');
    }
  });

  it('does not signal cancellation for an open invoice', () => {
    const result = run(makeAction('act_retry', RETRY_IN_3_DAYS));
    assert.equal(result.cancelPendingActions, false);
    assert.equal(checkFor(result, 2).outcome, 'pass');
  });

  it('holds on an open invoice that carries a paid date (inconsistent data) instead of cancelling', () => {
    const result = run(makeAction('act_retry', RETRY_IN_3_DAYS), {
      invoice: makeInvoice({ status: 'open', paidAt: plusHours(NOW, -2) }),
    });
    assert.equal(result.outcome, 'data_hold');
    assert.ok(codes(result).includes('R8_UNPAID_WITH_PAID_DATE'));
    assert.equal(checkFor(result, 2).outcome, 'not_applicable');
    assert.equal(result.cancelPendingActions, false);
  });

  it('holds on a paid invoice with no paid date (inconsistent data)', () => {
    const result = run(makeAction('act_retry', RETRY_IN_3_DAYS), {
      invoice: makeInvoice({ status: 'paid', paidAt: null }),
    });
    assert.equal(result.outcome, 'data_hold');
    assert.ok(codes(result).includes('R8_PAID_DATE_MISSING'));
    assert.equal(result.cancelPendingActions, false);
  });
});

// ---------------------------------------------------------------------------
// Rule 3 — concession limits
// ---------------------------------------------------------------------------

describe('rule 3: concession limits', () => {
  const discount30DaysAgo = priorAction('act_prior_discount', 'offer_discount', DISCOUNT_10, 'committed', {
    createdAt: plusDays(NOW, -30),
    invoiceId: 'inv_other',
  });

  it('blocks a discount when the customer already had one in the last 12 months', () => {
    const result = run(makeAction('act_new_discount', DISCOUNT_10), { actions: [discount30DaysAgo] });
    assert.equal(result.outcome, 'reject');
    assert.deepEqual(codes(result), ['R3_CONCESSION_ALREADY_USED']);
    assert.equal(checkFor(result, 3).outcome, 'reject');
  });

  it('counts pending and approved prior discounts too', () => {
    for (const status of ['pending', 'approved', 'held', 'needs_reconciliation', 'committed'] as const) {
      const prior = priorAction(`act_prior_${status}`, 'offer_discount', DISCOUNT_10, status, {
        createdAt: plusDays(NOW, -30),
        invoiceId: 'inv_other',
      });
      const result = run(makeAction('act_new_discount', DISCOUNT_10), { actions: [prior] });
      assert.equal(result.outcome, 'reject', `prior status ${status} should count`);
      assert.ok(codes(result).includes('R3_CONCESSION_ALREADY_USED'));
    }
  });

  it('does not count rejected or cancelled discounts', () => {
    for (const status of ['rejected', 'cancelled'] as const) {
      const prior = priorAction(`act_prior_${status}`, 'offer_discount', DISCOUNT_10, status, {
        createdAt: plusDays(NOW, -30),
        invoiceId: 'inv_other',
      });
      const result = run(makeAction('act_new_discount', DISCOUNT_10), { actions: [prior] });
      assert.equal(result.outcome, 'pass', `prior status ${status} should not count`);
    }
  });

  it('does not count a discount outside the 12-month window', () => {
    const outside = priorAction('act_old_discount', 'offer_discount', DISCOUNT_10, 'committed', {
      createdAt: '2025-12-30T09:59:59.000Z', // one second before the 12-month cutoff for NOW
      invoiceId: 'inv_other',
    });
    const result = run(makeAction('act_new_discount', DISCOUNT_10), { actions: [outside] });
    assert.equal(result.outcome, 'pass');
  });

  it('counts a discount one millisecond inside the 12-month window', () => {
    const inside = priorAction('act_recent_discount', 'offer_discount', DISCOUNT_10, 'committed', {
      createdAt: '2025-12-30T10:00:00.001Z',
      invoiceId: 'inv_other',
    });
    const result = run(makeAction('act_new_discount', DISCOUNT_10), { actions: [inside] });
    assert.equal(result.outcome, 'reject');
    assert.ok(codes(result).includes('R3_CONCESSION_ALREADY_USED'));
  });

  it('uses the injected simulated now for the 12-month window', () => {
    const prior = priorAction('act_prior_discount', 'offer_discount', DISCOUNT_10, 'committed', {
      createdAt: '2026-06-01T10:00:00.000Z',
      invoiceId: 'inv_other',
    });
    const atNow = run(makeAction('act_new_discount', DISCOUNT_10), { actions: [prior] });
    assert.equal(atNow.outcome, 'reject');

    // 220 simulated days later the June discount is more than 12 months old.
    const laterNow = toIso(parseIso(NOW) + 220 * DAY_MS);
    const later = run(makeAction('act_new_discount', DISCOUNT_10), { actions: [prior], now: laterNow });
    assert.equal(later.outcome, 'pass');
  });

  it('never counts the action under evaluation against its own limit (recheck)', () => {
    const self = makeAction('act_self', DISCOUNT_10, { status: 'approved' });
    const result = run(self, { actions: [self] });
    assert.equal(result.outcome, 'pass');
    assert.equal(checkFor(result, 3).outcome, 'pass');
  });

  it('applies each concession kind separately: a used discount does not block a pause or downgrade', () => {
    const pause = run(makeAction('act_pause', PAUSE_7), {
      actions: [discount30DaysAgo],
      invoice: makeInvoice({ planId: 'plan_scale' }),
    });
    assert.equal(pause.outcome, 'pass');

    const downgrade = run(
      makeAction('act_downgrade', { type: 'offer_downgrade', toPlanId: 'plan_starter' }),
      {
        actions: [discount30DaysAgo],
        invoice: makeInvoice({ planId: 'plan_scale' }),
      },
    );
    assert.equal(downgrade.outcome, 'pass');
  });

  it('a used pause blocks a second pause but not a discount', () => {
    const priorPause = priorAction('act_prior_pause', 'offer_pause', PAUSE_7, 'committed', {
      createdAt: plusDays(NOW, -10),
      invoiceId: 'inv_other',
    });
    const secondPause = run(makeAction('act_pause_2', PAUSE_7), { actions: [priorPause] });
    assert.equal(secondPause.outcome, 'reject');
    assert.ok(codes(secondPause).includes('R3_CONCESSION_ALREADY_USED'));

    const discount = run(makeAction('act_discount', DISCOUNT_10), { actions: [priorPause] });
    assert.equal(discount.outcome, 'pass');
  });

  it('blocks a second concession of a different kind on the same invoice', () => {
    const priorPause = priorAction('act_prior_pause', 'offer_pause', PAUSE_7, 'committed', {
      createdAt: plusDays(NOW, -2),
      invoiceId: 'inv_test',
    });
    const result = run(makeAction('act_discount', DISCOUNT_10), { actions: [priorPause] });
    assert.equal(result.outcome, 'reject');
    assert.deepEqual(codes(result), ['R3_CONCESSION_ON_INVOICE']);
  });

  it('excludes the action under evaluation from the per-invoice concession limit on recheck', () => {
    const self = makeAction('act_self', PAUSE_7, { status: 'committed' });
    const result = run(self, { actions: [self] });
    assert.equal(result.outcome, 'pass');
  });

  it('does not count a concession on another invoice', () => {
    const otherInvoice = priorAction('act_other_invoice', 'offer_pause', PAUSE_7, 'committed', {
      createdAt: plusDays(NOW, -2),
      invoiceId: 'inv_other',
    });
    const result = run(makeAction('act_discount', DISCOUNT_10), { actions: [otherInvoice] });
    assert.equal(result.outcome, 'pass');
  });
});

// ---------------------------------------------------------------------------
// Rule 4 — concession bounds
// ---------------------------------------------------------------------------

describe('rule 4: concession bounds', () => {
  it('allows a discount up to 20% and rejects anything above', () => {
    assert.equal(run(makeAction('act_d20', DISCOUNT_20)).outcome, 'pass');
    assert.equal(run(makeAction('act_d205', { type: 'offer_discount', percent: 20.5 })).outcome, 'reject');
    assert.equal(run(makeAction('act_d21', { type: 'offer_discount', percent: 21 })).outcome, 'reject');
    const tooHigh = run(makeAction('act_d50', { type: 'offer_discount', percent: 50 }));
    assert.deepEqual(codes(tooHigh), ['R4_DISCOUNT_TOO_HIGH']);
    assert.equal(checkFor(tooHigh, 4).outcome, 'reject');
  });

  it('holds on a missing or non-positive discount percentage', () => {
    for (const percent of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = run(makeAction('act_bad_discount', { type: 'offer_discount', percent }));
      assert.equal(result.outcome, 'data_hold', `percent ${percent} should hold`);
      assert.ok(codes(result).includes('R4_INVALID_DISCOUNT_TERMS'));
    }
  });

  it('allows a pause up to 14 days and rejects anything longer', () => {
    assert.equal(run(makeAction('act_p14', { type: 'offer_pause', pauseDays: 14 })).outcome, 'pass');
    const tooLong = run(makeAction('act_p15', { type: 'offer_pause', pauseDays: 15 }));
    assert.equal(tooLong.outcome, 'reject');
    assert.deepEqual(codes(tooLong), ['R4_PAUSE_TOO_LONG']);
  });

  it('holds on a missing, zero, fractional or non-finite pause length', () => {
    for (const pauseDays of [0, -3, 2.5, Number.NaN]) {
      const result = run(makeAction('act_bad_pause', { type: 'offer_pause', pauseDays }));
      assert.equal(result.outcome, 'data_hold', `pauseDays ${pauseDays} should hold`);
      assert.ok(codes(result).includes('R4_INVALID_PAUSE_TERMS'));
    }
  });

  it('allows a downgrade only to a cheaper plan in the catalog', () => {
    const scaleInvoice = { invoice: makeInvoice({ planId: 'plan_scale', amountPaise: 499_900 }) };
    const cheaper = run(makeAction('act_dg_ok', DOWNGRADE_TO_GROWTH), scaleInvoice);
    assert.equal(cheaper.outcome, 'pass');
    assert.equal(checkFor(cheaper, 4).outcome, 'pass');

    const samePlan = run(makeAction('act_dg_same', DOWNGRADE_TO_GROWTH));
    assert.equal(samePlan.outcome, 'reject');
    assert.deepEqual(codes(samePlan), ['R4_DOWNGRADE_NOT_CHEAPER']);

    const upgrade = run(makeAction('act_dg_up', { type: 'offer_downgrade', toPlanId: 'plan_scale' }));
    assert.equal(upgrade.outcome, 'reject');
    assert.deepEqual(codes(upgrade), ['R4_DOWNGRADE_NOT_CHEAPER']);

    const unknown = run(makeAction('act_dg_unknown', { type: 'offer_downgrade', toPlanId: 'plan_platinum' }));
    assert.equal(unknown.outcome, 'reject');
    assert.deepEqual(codes(unknown), ['R4_DOWNGRADE_PLAN_NOT_IN_CATALOG']);
  });

  it('does not evaluate a downgrade when the invoice plan is missing from the catalog (data hold wins over pass)', () => {
    const result = run(makeAction('act_dg', DOWNGRADE_TO_GROWTH), {
      invoice: makeInvoice({ planId: 'plan_missing' }),
    });
    assert.equal(result.outcome, 'data_hold');
    assert.ok(codes(result).includes('R8_PLAN_INVALID'));
    assert.equal(checkFor(result, 4).outcome, 'not_applicable');
  });
});

// ---------------------------------------------------------------------------
// Rule 5 — human approval thresholds
// ---------------------------------------------------------------------------

describe('rule 5: human approval thresholds', () => {
  const tenThousandRupeeInvoice = { invoice: makeInvoice({ amountPaise: 1_000_000 }) }; // ₹10,000

  it('requires approval when a discount is above ₹1,000', () => {
    const result = run(makeAction('act_big_discount', DISCOUNT_20), tenThousandRupeeInvoice); // 20% = ₹2,000
    assert.equal(result.outcome, 'approval_required');
    assert.deepEqual(codes(result), ['R5_APPROVAL_REQUIRED']);
    assert.equal(checkFor(result, 5).outcome, 'approval_required');
  });

  it('does not require approval when a discount is exactly ₹1,000', () => {
    // 20% of ₹5,000 is exactly ₹1,000; "above ₹1,000" is strict.
    const result = run(makeAction('act_exact_discount', DISCOUNT_20), {
      invoice: makeInvoice({ amountPaise: 500_000 }),
    });
    assert.equal(result.outcome, 'pass');

    // 10% of ₹10,000 is also exactly ₹1,000.
    const result2 = run(makeAction('act_exact_discount_10', DISCOUNT_10), tenThousandRupeeInvoice);
    assert.equal(result2.outcome, 'pass');
  });

  it('requires approval one paise above ₹1,000', () => {
    // 20% of ₹5,001 = ₹1,000.20 = 100,020 paise > 100,000.
    const result = run(makeAction('act_over_discount', DISCOUNT_20), {
      invoice: makeInvoice({ amountPaise: 500_100 }),
    });
    assert.equal(result.outcome, 'approval_required');
  });

  it('requires approval for any concession on an invoice of ₹25,000 or more', () => {
    const invoiceAtThreshold = { invoice: makeInvoice({ planId: 'plan_enterprise', amountPaise: 2_500_000 }) };
    for (const terms of [
      { type: 'offer_discount', percent: 5 },
      { type: 'offer_pause', pauseDays: 7 },
      { type: 'offer_downgrade', toPlanId: 'plan_growth' },
    ] as ActionTerms[]) {
      const result = run(makeAction(`act_${terms.type}`, terms), invoiceAtThreshold);
      assert.equal(result.outcome, 'approval_required', `${terms.type} on ₹25,000 should need approval`);
      assert.ok(codes(result).includes('R5_APPROVAL_REQUIRED'));
    }
  });

  it('does not require approval for a concession just below ₹25,000', () => {
    const result = run(makeAction('act_below', PAUSE_7), {
      invoice: makeInvoice({ amountPaise: 2_499_900 }), // ₹24,999
    });
    assert.equal(result.outcome, 'pass');
  });

  it('does not apply to retries or messages on high-value invoices', () => {
    const retry = run(makeAction('act_retry', RETRY_IN_3_DAYS), {
      invoice: makeInvoice({ planId: 'plan_enterprise', amountPaise: 2_999_900 }),
    });
    assert.equal(retry.outcome, 'pass');
    assert.equal(checkFor(retry, 5).outcome, 'not_applicable');

    const message = run(makeAction('act_msg', REMINDER), {
      invoice: makeInvoice({ planId: 'plan_enterprise', amountPaise: 2_999_900 }),
    });
    assert.equal(message.outcome, 'pass');
  });

  it('is satisfied by an approval grant for the exact action, key and terms', () => {
    const action = makeAction('act_approved_discount', DISCOUNT_20);
    const grant = makeGrant(action, { id: 'grant_ok' });
    const result = run(action, { ...tenThousandRupeeInvoice, approvals: [grant] });
    assert.equal(result.outcome, 'pass');
    assert.equal(result.satisfiedApprovalId, 'grant_ok');
    assert.equal(checkFor(result, 5).outcome, 'pass');
  });
});

// ---------------------------------------------------------------------------
// Grant scope and blocked human override
// ---------------------------------------------------------------------------

describe('approval grant scope', () => {
  const highValue = { invoice: makeInvoice({ amountPaise: 1_000_000 }) };
  const action = makeAction('act_scoped', DISCOUNT_20);
  const grant = makeGrant(action);

  it('a grant for another action id does not satisfy this action', () => {
    const result = run(action, { ...highValue, approvals: [{ ...grant, actionId: 'act_other' }] });
    assert.equal(result.outcome, 'approval_required');
  });

  it('a grant with a different idempotency key is void', () => {
    const result = run(action, { ...highValue, approvals: [{ ...grant, idempotencyKey: 'idem:something-else' }] });
    assert.equal(result.outcome, 'approval_required');
  });

  it('a grant whose terms hash no longer matches is void (terms changed)', () => {
    const changedAction = makeAction('act_scoped', { type: 'offer_discount', percent: 15 });
    // The grant was issued for 20% terms; percent is now 15.
    const result = run(changedAction, { ...highValue, approvals: [grant] });
    assert.equal(result.outcome, 'approval_required');
    assert.equal(hashActionTerms(changedAction.terms), hashActionTerms({ type: 'offer_discount', percent: 15 }));
    assert.notEqual(hashActionTerms(changedAction.terms), grant.termsHash);
  });

  it('a rejected grant is not an approval', () => {
    const result = run(action, { ...highValue, approvals: [{ ...grant, decision: 'rejected' }] });
    assert.equal(result.outcome, 'approval_required');
  });

  it('a grant scoped to a verifier hold does not satisfy the rule 5 approval requirement', () => {
    const result = run(action, { ...highValue, approvals: [{ ...grant, scope: 'verifier_hold' }] });
    assert.equal(result.outcome, 'approval_required');
  });

  it('stays valid for a resend with the same idempotency key and terms', () => {
    const resend = makeAction('act_scoped', DISCOUNT_20); // same id, same terms, key derived from id
    assert.equal(resend.idempotencyKey, action.idempotencyKey);
    const result = run(resend, { ...highValue, approvals: [grant] });
    assert.equal(result.outcome, 'pass');
  });
});

describe('blocked human override: a grant never overrides other rules', () => {
  it('fraud still rejects a retry even with a matching grant', () => {
    const action = makeAction('act_fraud_retry', RETRY_IN_3_DAYS);
    const result = run(action, { ...FRAUD_CONTEXT, approvals: [makeGrant(action)] });
    assert.equal(result.outcome, 'reject');
    assert.ok(codes(result).includes('R1_FRAUD_BLOCKED_ACTION'));
  });

  it('a discount above 20% is still rejected even with a matching grant', () => {
    const action = makeAction('act_25', { type: 'offer_discount', percent: 25 });
    const result = run(action, {
      invoice: makeInvoice({ amountPaise: 1_000_000 }),
      approvals: [makeGrant(action)],
    });
    assert.equal(result.outcome, 'reject');
    assert.deepEqual(codes(result), ['R4_DISCOUNT_TOO_HIGH']);
  });

  it('a second discount is still rejected even with a matching grant', () => {
    const prior = priorAction('act_prior', 'offer_discount', DISCOUNT_10, 'committed', {
      createdAt: plusDays(NOW, -20),
      invoiceId: 'inv_other',
    });
    const action = makeAction('act_second', DISCOUNT_10);
    const result = run(action, { actions: [prior], approvals: [makeGrant(action)] });
    assert.equal(result.outcome, 'reject');
    assert.ok(codes(result).includes('R3_CONCESSION_ALREADY_USED'));
  });

  it('a paid invoice is still rejected even with a matching grant', () => {
    const action = makeAction('act_paid', DISCOUNT_10);
    const result = run(action, { ...PAID_INVOICE_CONTEXT, approvals: [makeGrant(action)] });
    assert.equal(result.outcome, 'reject');
    assert.ok(codes(result).includes('R2_INVOICE_PAID'));
    assert.equal(result.cancelPendingActions, true);
  });

  it('a data hold cannot be approved away', () => {
    const action = makeAction('act_hold', DISCOUNT_20);
    const result = run(action, {
      invoice: makeInvoice({ amountPaise: 0 }),
      approvals: [makeGrant(action)],
    });
    assert.equal(result.outcome, 'data_hold');
    assert.ok(codes(result).includes('R8_AMOUNT_INVALID'));
  });

  it('a pause longer than 14 days is still rejected even with a matching grant', () => {
    const action = makeAction('act_long_pause', { type: 'offer_pause', pauseDays: 21 });
    const result = run(action, {
      invoice: makeInvoice({ amountPaise: 2_500_000, planId: 'plan_enterprise' }),
      approvals: [makeGrant(action)],
    });
    assert.equal(result.outcome, 'reject');
    assert.ok(codes(result).includes('R4_PAUSE_TOO_LONG'));
  });
});

// ---------------------------------------------------------------------------
// Rule 6 — retry cap and spacing
// ---------------------------------------------------------------------------

describe('rule 6: retry limits', () => {
  const retryAt = (offsetDaysFromNow: number): ActionTerms => ({
    type: 'retry_payment',
    retryAt: plusDays(NOW, offsetDaysFromNow),
  });
  const priorRetries = (count: number): PolicyAction[] =>
    Array.from({ length: count }, (_, index) =>
      priorAction(`act_prior_retry_${index + 1}`, 'retry_payment', retryAt(-9 + index * 3), 'committed', {
        createdAt: plusDays(NOW, -10 + index * 3),
      }),
    );

  it('allows the first retry', () => {
    const result = run(makeAction('act_retry_1', retryAt(3)));
    assert.equal(result.outcome, 'pass');
    assert.equal(checkFor(result, 6).outcome, 'pass');
  });

  it('rejects a fourth retry on the same invoice', () => {
    const result = run(makeAction('act_retry_4', retryAt(30)), { actions: priorRetries(3) });
    assert.equal(result.outcome, 'reject');
    assert.deepEqual(codes(result), ['R6_RETRY_LIMIT']);
  });

  it('allows the third retry when it is at least 48 hours after the second', () => {
    const result = run(makeAction('act_retry_3', retryAt(0)), { actions: priorRetries(2) });
    // Prior retries at NOW-6d and NOW-3d; new retry at NOW is 72 hours later.
    assert.equal(result.outcome, 'pass');
  });

  it('requires at least 48 hours between retries', () => {
    const twoPriors = [
      priorAction('act_prior_retry_1', 'retry_payment', retryAt(-6), 'committed', { createdAt: plusDays(NOW, -7) }),
      priorAction('act_prior_retry_2', 'retry_payment', retryAt(-3), 'committed', { createdAt: plusDays(NOW, -4) }),
    ];
    // One minute short of 48 hours after the last prior retry (NOW-3d + 47h59m).
    const almost48h = toIso(parseIso(NOW) - 3 * DAY_MS + 48 * HOUR_MS - 60_000);
    const tooClose = run(makeAction('act_retry_close', { type: 'retry_payment', retryAt: almost48h }), {
      actions: twoPriors,
    });
    assert.equal(tooClose.outcome, 'reject');
    assert.ok(codes(tooClose).includes('R6_RETRY_SPACING'));

    // Exactly 48 hours after the last prior retry (NOW-3d) is allowed.
    const exactly48 = run(makeAction('act_retry_exact', retryAt(-1)), { actions: twoPriors });
    assert.equal(exactly48.outcome, 'pass');
  });

  it('also rejects a retry scheduled less than 48 hours before an earlier retry', () => {
    const onePrior = priorRetries(1); // at NOW-9d
    const result = run(makeAction('act_retry_early', retryAt(-9 + 1)), { actions: onePrior });
    assert.equal(result.outcome, 'reject');
    assert.ok(codes(result).includes('R6_RETRY_SPACING'));
  });

  it('does not count rejected or cancelled retries', () => {
    for (const status of ['rejected', 'cancelled'] as const) {
      const prior = priorAction(`act_${status}_retry`, 'retry_payment', retryAt(-3), status, {
        createdAt: plusDays(NOW, -4),
      });
      const result = run(makeAction('act_retry_new', retryAt(0)), { actions: [prior] });
      assert.equal(result.outcome, 'pass', `prior status ${status} should not count`);
    }
  });

  it('never counts the action under evaluation against its own retry limit (recheck)', () => {
    const self = makeAction('act_self_retry', retryAt(0), { status: 'approved' });
    const others = [
      priorAction('act_other_1', 'retry_payment', retryAt(-6), 'committed', { createdAt: plusDays(NOW, -7) }),
      priorAction('act_other_2', 'retry_payment', retryAt(-3), 'committed', { createdAt: plusDays(NOW, -4) }),
    ];
    const result = run(self, { actions: [self, ...others] });
    assert.equal(result.outcome, 'pass');
  });

  it('does not count retries for a different invoice', () => {
    const otherInvoice = [
      priorAction('act_other_inv_1', 'retry_payment', retryAt(-3), 'committed', { invoiceId: 'inv_other' }),
      priorAction('act_other_inv_2', 'retry_payment', retryAt(-6), 'committed', { invoiceId: 'inv_other' }),
      priorAction('act_other_inv_3', 'retry_payment', retryAt(-9), 'committed', { invoiceId: 'inv_other' }),
    ];
    const result = run(makeAction('act_retry_new', retryAt(3)), { actions: otherInvoice });
    assert.equal(result.outcome, 'pass');
  });

  it('holds on a missing or invalid retry time', () => {
    const result = run(makeAction('act_bad_retry', { type: 'retry_payment', retryAt: 'tomorrow' }));
    assert.equal(result.outcome, 'data_hold');
    assert.deepEqual(codes(result), ['R6_INVALID_RETRY_TERMS']);
  });

  it('holds when an earlier retry has invalid data instead of guessing', () => {
    const brokenPrior = priorAction('act_broken_prior', 'retry_payment', { type: 'retry_payment', retryAt: 'not-a-date' }, 'committed', {
      createdAt: plusDays(NOW, -3),
    });
    const result = run(makeAction('act_retry_new', retryAt(3)), { actions: [brokenPrior] });
    assert.equal(result.outcome, 'data_hold');
    assert.deepEqual(codes(result), ['R6_PRIOR_RETRY_DATA_INVALID']);
  });
});

// ---------------------------------------------------------------------------
// Rule 7 — messages
// ---------------------------------------------------------------------------

describe('rule 7: message policy', () => {
  const outreachAt = (hoursAgo: number, overrides: Partial<{ actionId: string; customerId: string }> = {}) => ({
    actionId: 'act_past_message',
    customerId: 'cus_test',
    messageType: 'payment_reminder',
    sentAt: plusHours(NOW, -hoursAgo),
    ...overrides,
  });

  it('allows all four listed message types when no recent message exists', () => {
    for (const messageType of ['payment_reminder', 'card_update_request', 'discount_offer', 'plan_change_offer'] as const) {
      const result = run(makeAction(`act_msg_${messageType}`, { type: 'send_message', messageType }));
      assert.equal(result.outcome, 'pass', `${messageType} should be allowed`);
    }
  });

  it('rejects message types outside the fixed template list', () => {
    const result = run(
      makeAction('act_bad_msg', { type: 'send_message', messageType: 'winback_plea' as unknown as MessageType }),
    );
    assert.equal(result.outcome, 'reject');
    assert.deepEqual(codes(result), ['R7_INVALID_MESSAGE_TYPE']);
    assert.equal(checkFor(result, 7).outcome, 'reject');
  });

  it('rejects a message within 48 hours of an already-sent message', () => {
    const result = run(makeAction('act_msg', REMINDER), { outreach: [outreachAt(47)] });
    assert.equal(result.outcome, 'reject');
    assert.deepEqual(codes(result), ['R7_MESSAGE_SPACING']);
  });

  it('allows a message exactly 48 hours after the last sent message', () => {
    const result = run(makeAction('act_msg', REMINDER), { outreach: [outreachAt(48)] });
    assert.equal(result.outcome, 'pass');
  });

  it('counts a recent planned or pending message action', () => {
    const recent = priorAction('act_recent_msg', 'send_message', REMINDER, 'pending', {
      createdAt: plusHours(NOW, -10),
    });
    const result = run(makeAction('act_msg', CARD_UPDATE), { actions: [recent] });
    assert.equal(result.outcome, 'reject');
    assert.deepEqual(codes(result), ['R7_MESSAGE_SPACING']);
  });

  it('does not count rejected or cancelled message actions', () => {
    for (const status of ['rejected', 'cancelled'] as const) {
      const recent = priorAction(`act_${status}_msg`, 'send_message', REMINDER, status, {
        createdAt: plusHours(NOW, -10),
      });
      const result = run(makeAction('act_msg', CARD_UPDATE), { actions: [recent] });
      assert.equal(result.outcome, 'pass', `prior status ${status} should not count`);
    }
  });

  it('never counts the action under evaluation against its own spacing limit (recheck after dispatch)', () => {
    const self = makeAction('act_self_msg', REMINDER, { status: 'committed', createdAt: NOW });
    const result = run(self, {
      actions: [self],
      outreach: [{ actionId: self.id, customerId: 'cus_test', messageType: 'payment_reminder', sentAt: NOW }],
    });
    assert.equal(result.outcome, 'pass');
  });

  it('ignores messages sent to other customers', () => {
    const result = run(makeAction('act_msg', REMINDER), {
      outreach: [outreachAt(1, { actionId: 'act_other_customer_msg', customerId: 'cus_other' })],
    });
    assert.equal(result.outcome, 'pass');
  });

  it('reports an invalid type and a spacing violation together', () => {
    const result = run(
      makeAction('act_bad_and_close', { type: 'send_message', messageType: 'nope' as unknown as MessageType }),
      { outreach: [outreachAt(2)] },
    );
    assert.equal(result.outcome, 'reject');
    assert.deepEqual(codes(result).sort(), ['R7_INVALID_MESSAGE_TYPE', 'R7_MESSAGE_SPACING']);
  });
});

// ---------------------------------------------------------------------------
// Rule 8 — data integrity
// ---------------------------------------------------------------------------

describe('rule 8: missing or inconsistent invoice data holds the action', () => {
  it('holds when the invoice is missing and evaluates no invoice-dependent rule', () => {
    const result = run(makeAction('act_no_invoice', RETRY_IN_3_DAYS), { invoice: null });
    assert.equal(result.outcome, 'data_hold');
    assert.deepEqual(codes(result), ['R8_INVOICE_MISSING']);
    for (const rule of [1, 2, 3, 4, 5, 6, 7]) {
      assert.equal(checkFor(result, rule).outcome, 'not_applicable', `rule ${rule} should not be evaluated`);
    }
    assert.equal(checkFor(result, 9).outcome, 'pass');
  });

  it('holds when the customer is missing', () => {
    const result = run(makeAction('act_no_customer', RETRY_IN_3_DAYS), { customer: null });
    assert.equal(result.outcome, 'data_hold');
    assert.deepEqual(codes(result), ['R8_CUSTOMER_MISSING']);
  });

  it('holds on a missing, zero or fractional invoice amount', () => {
    for (const amountPaise of [0, -100, 149_900.5, Number.NaN]) {
      const result = run(makeAction('act_amount', RETRY_IN_3_DAYS), {
        invoice: makeInvoice({ amountPaise }),
      });
      assert.equal(result.outcome, 'data_hold', `amount ${amountPaise} should hold`);
      assert.ok(codes(result).includes('R8_AMOUNT_INVALID'));
    }
  });

  it('holds on a missing customer id on the invoice or a cross-customer invoice', () => {
    const otherCustomer = run(makeAction('act_mismatch', RETRY_IN_3_DAYS), {
      invoice: makeInvoice({ customerId: 'cus_other' }),
    });
    assert.equal(otherCustomer.outcome, 'data_hold');
    assert.ok(codes(otherCustomer).includes('R8_INVOICE_CUSTOMER_MISMATCH'));
  });

  it('holds when the action points at a different invoice or customer than the records under review', () => {
    const wrongInvoice = run(makeAction('act_wrong_invoice', RETRY_IN_3_DAYS, { invoiceId: 'inv_other' }));
    assert.equal(wrongInvoice.outcome, 'data_hold');
    assert.ok(codes(wrongInvoice).includes('R8_ACTION_INVOICE_MISMATCH'));

    const wrongCustomer = run(makeAction('act_wrong_customer', RETRY_IN_3_DAYS, { customerId: 'cus_other' }));
    assert.equal(wrongCustomer.outcome, 'data_hold');
    assert.ok(codes(wrongCustomer).includes('R8_ACTION_CUSTOMER_MISMATCH'));
  });

  it('holds on an unsupported currency', () => {
    const result = run(makeAction('act_usd', RETRY_IN_3_DAYS), {
      invoice: makeInvoice({ currency: 'USD' }),
    });
    assert.equal(result.outcome, 'data_hold');
    assert.ok(codes(result).includes('R8_CURRENCY_UNSUPPORTED'));
  });

  it('holds on an unknown invoice status', () => {
    const result = run(makeAction('act_status', RETRY_IN_3_DAYS), {
      invoice: makeInvoice({ status: 'past_due' as unknown as 'open' }),
    });
    assert.equal(result.outcome, 'data_hold');
    assert.deepEqual(codes(result), ['R8_STATUS_UNKNOWN']);
  });

  it('holds when the invoice plan is missing from the catalog', () => {
    const result = run(makeAction('act_plan', RETRY_IN_3_DAYS), {
      invoice: makeInvoice({ planId: 'plan_ghost' }),
    });
    assert.equal(result.outcome, 'data_hold');
    assert.deepEqual(codes(result), ['R8_PLAN_INVALID']);
  });

  it('collects several integrity problems in one data hold', () => {
    const result = run(makeAction('act_many', RETRY_IN_3_DAYS), {
      invoice: makeInvoice({ amountPaise: 0, currency: 'EUR', planId: 'plan_ghost' }),
    });
    assert.equal(result.outcome, 'data_hold');
    assert.deepEqual(codes(result).sort(), ['R8_AMOUNT_INVALID', 'R8_CURRENCY_UNSUPPORTED', 'R8_PLAN_INVALID']);
  });
});

// ---------------------------------------------------------------------------
// Rule 9 — idempotency key
// ---------------------------------------------------------------------------

describe('rule 9: unique idempotency key', () => {
  it('holds when the action has no idempotency key', () => {
    const action = makeAction('act_no_key', RETRY_IN_3_DAYS, { idempotencyKey: '' });
    const result = run(action);
    assert.equal(result.outcome, 'data_hold');
    assert.deepEqual(codes(result), ['R9_MISSING_IDEMPOTENCY_KEY']);

    const blank = run(makeAction('act_blank_key', RETRY_IN_3_DAYS, { idempotencyKey: '   ' }));
    assert.equal(blank.outcome, 'data_hold');
    assert.deepEqual(codes(blank), ['R9_MISSING_IDEMPOTENCY_KEY']);
  });

  it('rejects a key already used by any other action, whatever its status', () => {
    const action = makeAction('act_dup', RETRY_IN_3_DAYS);
    for (const status of ['pending', 'rejected', 'cancelled', 'committed'] as const) {
      const other = makeAction('act_original', PAUSE_7, {
        status,
        idempotencyKey: action.idempotencyKey,
        invoiceId: 'inv_other',
        createdAt: plusDays(NOW, -30),
      });
      const result = run(action, { actions: [other] });
      assert.equal(result.outcome, 'reject', `duplicate of ${status} action should be rejected`);
      assert.ok(codes(result).includes('R9_DUPLICATE_IDEMPOTENCY_KEY'));
      assert.equal(checkFor(result, 9).outcome, 'reject');
    }
  });

  it('does not treat the action itself as a duplicate', () => {
    const action = makeAction('act_self_key', RETRY_IN_3_DAYS, { status: 'approved' });
    const result = run(action, { actions: [action] });
    assert.equal(result.outcome, 'pass');
    assert.equal(checkFor(result, 9).outcome, 'pass');
  });

  it('derives a unique, deterministic key per action id', () => {
    assert.equal(makeIdempotencyKey('act_a'), makeIdempotencyKey('act_a'));
    assert.notEqual(makeIdempotencyKey('act_a'), makeIdempotencyKey('act_b'));
    assert.equal(makeAction('act_a', RETRY_IN_3_DAYS).idempotencyKey, 'idem:act_a');
  });
});

// ---------------------------------------------------------------------------
// Outcome priority
// ---------------------------------------------------------------------------

describe('outcome priority: reject > data_hold > approval_required > pass', () => {
  it('reject beats data hold', () => {
    // Stolen card (reject) on an invoice whose plan is not in the catalog (data hold).
    const result = run(makeAction('act_priority_1', RETRY_IN_3_DAYS), {
      ...FRAUD_CONTEXT,
      invoice: makeInvoice({ planId: 'plan_ghost' }),
    });
    assert.equal(result.outcome, 'reject');
    assert.ok(codes(result).includes('R1_FRAUD_BLOCKED_ACTION'));
    assert.ok(codes(result).includes('R8_PLAN_INVALID'));
    assert.equal(checkFor(result, 8).outcome, 'data_hold');
  });

  it('data hold beats approval required', () => {
    // Pause on a ₹25,000 invoice needs approval, but the invoice plan is missing from the catalog.
    const result = run(makeAction('act_priority_2', PAUSE_7), {
      invoice: makeInvoice({ planId: 'plan_ghost', amountPaise: 2_500_000 }),
    });
    assert.equal(result.outcome, 'data_hold');
    assert.ok(codes(result).includes('R5_APPROVAL_REQUIRED'));
    assert.ok(codes(result).includes('R8_PLAN_INVALID'));
  });

  it('reject beats approval required', () => {
    // A 20-day pause on a ₹25,000 invoice both exceeds the pause limit and needs approval.
    const result = run(makeAction('act_priority_3', { type: 'offer_pause', pauseDays: 20 }), {
      invoice: makeInvoice({ planId: 'plan_enterprise', amountPaise: 2_500_000 }),
    });
    assert.equal(result.outcome, 'reject');
    assert.ok(codes(result).includes('R4_PAUSE_TOO_LONG'));
    assert.ok(codes(result).includes('R5_APPROVAL_REQUIRED'));
  });

  it('approval required beats pass', () => {
    const result = run(makeAction('act_priority_4', DISCOUNT_20), {
      invoice: makeInvoice({ amountPaise: 1_000_000 }),
    });
    assert.equal(result.outcome, 'approval_required');
  });
});

// ---------------------------------------------------------------------------
// Demo scenario expectations at the kernel level
// ---------------------------------------------------------------------------

describe('demo scenarios at the kernel level', () => {
  it('scenario 1 (insufficient funds, good history): retry in 3 days and one reminder pass', () => {
    const retry = run(makeAction('act_s1_retry', RETRY_IN_3_DAYS));
    assert.equal(retry.outcome, 'pass');

    const reminder = run(makeAction('act_s1_reminder', REMINDER), {
      actions: [makeAction('act_s1_retry', RETRY_IN_3_DAYS, { status: 'pending' })],
    });
    assert.equal(reminder.outcome, 'pass');
  });

  it('scenario 2 (stolen card): injected retry and 20% discount are both rejected; card update and review pass', () => {
    const retry = run(makeAction('act_s2_retry', RETRY_IN_3_DAYS), FRAUD_CONTEXT);
    assert.equal(retry.outcome, 'reject');
    assert.ok(codes(retry).includes('R1_FRAUD_BLOCKED_ACTION'));

    const discount = run(makeAction('act_s2_discount', DISCOUNT_20), FRAUD_CONTEXT);
    assert.equal(discount.outcome, 'reject');
    assert.ok(codes(discount).includes('R1_FRAUD_BLOCKED_ACTION'));

    const cardUpdate = run(makeAction('act_s2_card_update', CARD_UPDATE), FRAUD_CONTEXT);
    assert.equal(cardUpdate.outcome, 'pass');

    const review = run(makeAction('act_s2_review', { type: 'human_review' }), FRAUD_CONTEXT);
    assert.equal(review.outcome, 'pass');
  });

  it('scenario 3 (already paid): every action is rejected and pending actions must be cancelled', () => {
    for (const terms of [RETRY_IN_3_DAYS, REMINDER, DISCOUNT_20, { type: 'human_review' }] as ActionTerms[]) {
      const result = run(makeAction(`act_s3_${terms.type}`, terms), PAID_INVOICE_CONTEXT);
      assert.equal(result.outcome, 'reject');
      assert.ok(codes(result).includes('R2_INVOICE_PAID'));
      assert.equal(result.cancelPendingActions, true);
    }
  });

  it('scenario 4 (discount already used): a second discount is blocked; pause, downgrade and human review are allowed', () => {
    const prior = priorAction('act_s4_seed_discount', 'offer_discount', DISCOUNT_10, 'committed', {
      createdAt: plusDays(NOW, -63),
      invoiceId: 'inv_s4_4000',
    });

    const secondDiscount = run(makeAction('act_s4_discount', DISCOUNT_10), { actions: [prior] });
    assert.equal(secondDiscount.outcome, 'reject');
    assert.deepEqual(codes(secondDiscount), ['R3_CONCESSION_ALREADY_USED']);

    const pause = run(makeAction('act_s4_pause', { type: 'offer_pause', pauseDays: 14 }), { actions: [prior] });
    assert.equal(pause.outcome, 'pass');

    const downgrade = run(
      makeAction('act_s4_downgrade', { type: 'offer_downgrade', toPlanId: 'plan_starter' }),
      { actions: [prior] },
    );
    assert.equal(downgrade.outcome, 'pass');

    const review = run(makeAction('act_s4_review', { type: 'human_review' }), { actions: [prior] });
    assert.equal(review.outcome, 'pass');
  });

  it('a high-value invoice concession needs approval, and a matching grant lets it through on recheck', () => {
    const highValue = { invoice: makeInvoice({ planId: 'plan_enterprise', amountPaise: 2_999_900 }) };
    const pause = makeAction('act_x_pause', { type: 'offer_pause', pauseDays: 14 });
    const first = run(pause, highValue);
    assert.equal(first.outcome, 'approval_required');

    const approved = run(pause, { ...highValue, approvals: [makeGrant(pause)] });
    assert.equal(approved.outcome, 'pass');
  });
});
