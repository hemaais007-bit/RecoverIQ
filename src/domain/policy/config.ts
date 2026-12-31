/**
 * Every policy limit lives here and nowhere else.
 *
 * The kernel is pure TypeScript that reads only these numbers; changing a
 * limit is a one-file change. Money is integer paise (₹1 = 100 paise).
 */

import { COUNTED_ACTION_STATUSES, FRAUD_FAILURE_CODES, MESSAGE_TYPES } from '../types.ts';

export const POLICY = {
  /** Rule 1: any failed payment on the invoice with one of these codes blocks retries and concessions. */
  fraudFailureCodes: FRAUD_FAILURE_CODES,

  /** Rule 2: a paid invoice cancels everything. */

  /** Rule 3: concession frequency. */
  concession: {
    /** Rolling window per customer, in calendar months. */
    windowMonths: 12,
    /** At most one discount, one pause and one downgrade per customer per window. */
    maxPerCustomerPerKind: 1,
    /** At most one concession (of any kind) per invoice. */
    maxPerInvoice: 1,
  },

  /** Rule 4: concession bounds. */
  discount: {
    /** Discount percentage may not exceed this value. */
    maxPercent: 20,
    /** Rule 5: a discount worth strictly more than this many paise needs human approval (₹1,000). */
    approvalAbovePaise: 100_000,
  },
  pause: {
    /** Pause length may not exceed this many days. */
    maxDays: 14,
  },

  /** Rule 5: any concession on an invoice of at least this amount needs human approval (₹25,000). */
  highValueInvoicePaise: 2_500_000,

  /** Rule 6: retries. */
  retry: {
    maxPerInvoice: 3,
    minSpacingHours: 48,
  },

  /** Rule 7: messages. */
  message: {
    allowedTypes: MESSAGE_TYPES,
    minSpacingHours: 48,
  },

  /** Rule 9: idempotency keys are derived from the unique action id. */
  idempotencyKeyPrefix: 'idem:',

  /** Action statuses that count against limits when the kernel rechecks an action. */
  countedStatuses: COUNTED_ACTION_STATUSES,
} as const;

export const RUPEE_PAISE = 100;
