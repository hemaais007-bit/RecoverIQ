/**
 * RecoverIQ policy kernel.
 *
 * Pure TypeScript. No AI, no database, no system clock, no I/O. Every limit
 * comes from `config.ts` and every date is derived from the injected
 * `context.now`. The kernel is the only component allowed to decide whether a
 * proposed action may proceed.
 *
 * Outcomes, highest priority first:
 *   reject  >  data_hold  >  approval_required  >  pass
 *
 * All nine rules are always evaluated and reported as individual checks. An
 * action never counts against its own limits when it is rechecked.
 */

import { formatPaise, percentOfPaise } from '../money.ts';
import { HOUR_MS, isWithinLastMonths, isValidIso, parseIso, toIso } from '../time.ts';
import {
  CURRENCY,
  INVOICE_STATUSES,
  isConcessionType,
  isMessageType,
  type ActionStatus,
  type ActionType,
  type ApprovalDecision,
  type ApprovalScope,
  type ConcessionType,
  type InvoiceStatus,
  type KernelOutcome,
} from '../types.ts';
import { POLICY } from './config.ts';
import {
  hashActionTerms,
  type ActionTerms,
  type OfferDiscountTerms,
  type OfferDowngradeTerms,
  type OfferPauseTerms,
  type RetryPaymentTerms,
  type SendMessageTerms,
} from './terms.ts';

// ---------------------------------------------------------------------------
// Policy views (plain data; assembled by the application layer from tools)
// ---------------------------------------------------------------------------

export interface PolicyCustomer {
  id: string;
  name: string;
  email: string;
}

export interface PolicyInvoice {
  id: string;
  customerId: string;
  planId: string;
  amountPaise: number;
  currency: string;
  status: string;
  paidAt: string | null;
  dueAt: string;
}

export interface PolicyPayment {
  id: string;
  invoiceId: string;
  status: string;
  failureCode: string | null;
  attemptedAt: string;
}

export interface PolicyPlan {
  id: string;
  name: string;
  pricePaise: number;
}

export interface PolicyAction {
  id: string;
  customerId: string;
  invoiceId: string;
  type: ActionType;
  status: ActionStatus;
  terms: ActionTerms;
  idempotencyKey: string;
  createdAt: string;
}

/** A message that was actually dispatched to the customer. */
export interface PolicyOutreach {
  actionId: string;
  customerId: string;
  messageType: string;
  sentAt: string;
}

export interface PolicyApprovalGrant {
  id: string;
  actionId: string;
  idempotencyKey: string;
  termsHash: string;
  scope: ApprovalScope;
  decision: ApprovalDecision;
}

export interface PolicyContext {
  /** Injected simulated now (ISO-8601 UTC). The kernel never reads the real clock. */
  now: string;
  customer: PolicyCustomer | null;
  invoice: PolicyInvoice | null;
  /** All payments on the invoice under review. */
  payments: PolicyPayment[];
  /** Full plans catalog. */
  plans: PolicyPlan[];
  /**
   * Proposed actions for this customer across all invoices (any status, any
   * round). The action under evaluation may be present; it is ignored by id.
   */
  actions: PolicyAction[];
  /** Messages already sent to this customer. */
  outreach: PolicyOutreach[];
  /** Approval grants (approved or rejected) for this customer's actions. */
  approvals: PolicyApprovalGrant[];
}

// ---------------------------------------------------------------------------
// Kernel result types
// ---------------------------------------------------------------------------

export type CheckOutcome = KernelOutcome | 'not_applicable';

export interface PolicyCheck {
  /** Rule number from the specification, 1..9. */
  rule: number;
  name: string;
  outcome: CheckOutcome;
  detail: string;
}

export interface PolicyFailure {
  rule: number;
  code: string;
  message: string;
  outcome: KernelOutcome;
}

export interface PolicyKernelResult {
  outcome: KernelOutcome;
  /** One entry per rule, in rule order 1..9. */
  checks: PolicyCheck[];
  /** Flattened list of everything that did not pass. */
  failures: PolicyFailure[];
  /** True when the kernel found the invoice already paid (caller must cancel pending actions). */
  cancelPendingActions: boolean;
  /** Approval grant that satisfied the rule 5 requirement, when one did. */
  satisfiedApprovalId: string | null;
}

export interface EvaluateActionInput {
  action: PolicyAction;
  context: PolicyContext;
}

// ---------------------------------------------------------------------------
// Rule metadata and helpers
// ---------------------------------------------------------------------------

export const RULE_NAMES = {
  1: 'Fraud restriction',
  2: 'Paid invoice',
  3: 'Concession limits',
  4: 'Concession bounds',
  5: 'Human approval threshold',
  6: 'Retry limits',
  7: 'Message policy',
  8: 'Invoice data integrity',
  9: 'Idempotency key',
} as const;

const OUTCOME_PRIORITY: Record<CheckOutcome, number> = {
  not_applicable: 0,
  pass: 0,
  approval_required: 1,
  data_hold: 2,
  reject: 3,
};

const CONCESSION_LABELS: Record<ConcessionType, string> = {
  offer_discount: 'discount',
  offer_pause: 'pause',
  offer_downgrade: 'downgrade',
};

interface FindingFailure {
  code: string;
  message: string;
}

interface RuleFinding {
  outcome: CheckOutcome;
  failures: FindingFailure[];
  detail: string;
}

function pass(detail: string): RuleFinding {
  return { outcome: 'pass', failures: [], detail };
}

function notApplicable(detail: string): RuleFinding {
  return { outcome: 'not_applicable', failures: [], detail };
}

function fail(outcome: Exclude<KernelOutcome, 'pass'>, failures: FindingFailure[]): RuleFinding {
  return { outcome, failures, detail: failures.map((failure) => failure.message).join(' ') };
}

function termsOf<T>(action: PolicyAction): Partial<T> {
  const terms: unknown = action.terms;
  if (terms === null || typeof terms !== 'object') return {};
  return terms as Partial<T>;
}

function isFraudFailureCode(code: string | null): boolean {
  return code !== null && (POLICY.fraudFailureCodes as readonly string[]).includes(code);
}

function findMatchingGrant(action: PolicyAction, approvals: PolicyApprovalGrant[]): PolicyApprovalGrant | null {
  const termsHash = hashActionTerms(action.terms);
  return (
    approvals.find(
      (grant) =>
        grant.decision === 'approved' &&
        grant.scope === 'approval_required' &&
        grant.actionId === action.id &&
        grant.idempotencyKey === action.idempotencyKey &&
        grant.termsHash === termsHash,
    ) ?? null
  );
}

// ---------------------------------------------------------------------------
// Kernel
// ---------------------------------------------------------------------------

export function evaluateAction(input: EvaluateActionInput): PolicyKernelResult {
  const { action, context } = input;
  const nowMs = parseIso(context.now);
  const { customer, invoice, plans } = context;

  const checks: PolicyCheck[] = [];
  const failures: PolicyFailure[] = [];
  let satisfiedApprovalId: string | null = null;
  let cancelPendingActions = false;

  const countedStatuses: ReadonlySet<string> = new Set(POLICY.countedStatuses);
  /** Other actions that count against limits. The action under evaluation never counts against itself. */
  const isCountedOther = (other: PolicyAction): boolean =>
    other.id !== action.id && countedStatuses.has(other.status);

  const record = (rule: number, finding: RuleFinding): void => {
    checks.push({
      rule,
      name: RULE_NAMES[rule as keyof typeof RULE_NAMES],
      outcome: finding.outcome,
      detail: finding.detail,
    });
    if (finding.outcome !== 'pass' && finding.outcome !== 'not_applicable') {
      for (const failure of finding.failures) {
        failures.push({ rule, code: failure.code, message: failure.message, outcome: finding.outcome });
      }
    }
  };

  // ---- Rule 8 inputs: validate the invoice data other rules depend on ----
  const customerPresent = customer !== null && customer !== undefined;
  const invoicePresent = invoice !== null && invoice !== undefined;

  let amountValid = false;
  let statusValid = false;
  let paidDateConsistent = false;
  let currentPlan: PolicyPlan | null = null;
  const integrityProblems: FindingFailure[] = [];

  if (!customerPresent) {
    integrityProblems.push({ code: 'R8_CUSTOMER_MISSING', message: 'Customer record is missing.' });
  }
  if (!invoicePresent) {
    integrityProblems.push({ code: 'R8_INVOICE_MISSING', message: 'Invoice record is missing.' });
  }

  if (customerPresent && action.customerId !== customer.id) {
    integrityProblems.push({
      code: 'R8_ACTION_CUSTOMER_MISMATCH',
      message: 'Action customer does not match the customer under review.',
    });
  }

  if (invoicePresent) {
    if (action.invoiceId !== invoice.id) {
      integrityProblems.push({
        code: 'R8_ACTION_INVOICE_MISMATCH',
        message: 'Action invoice does not match the invoice under review.',
      });
    }
    if (customerPresent && invoice.customerId !== customer.id) {
      integrityProblems.push({
        code: 'R8_INVOICE_CUSTOMER_MISMATCH',
        message: 'Invoice does not belong to the customer under review.',
      });
    }

    amountValid = Number.isSafeInteger(invoice.amountPaise) && invoice.amountPaise > 0;
    if (!amountValid) {
      integrityProblems.push({ code: 'R8_AMOUNT_INVALID', message: 'Invoice amount is missing or invalid.' });
    }

    if (invoice.currency !== CURRENCY) {
      integrityProblems.push({
        code: 'R8_CURRENCY_UNSUPPORTED',
        message: 'Invoice currency is missing or unsupported (expected INR).',
      });
    }

    statusValid = (INVOICE_STATUSES as readonly string[]).includes(invoice.status);
    if (!statusValid) {
      integrityProblems.push({ code: 'R8_STATUS_UNKNOWN', message: 'Invoice status is unknown.' });
    } else if ((invoice.status as InvoiceStatus) === 'paid') {
      paidDateConsistent = isValidIso(invoice.paidAt);
      if (!paidDateConsistent) {
        integrityProblems.push({
          code: 'R8_PAID_DATE_MISSING',
          message: 'Invoice is marked paid but has no valid paid date.',
        });
      }
    } else {
      paidDateConsistent = invoice.paidAt === null || invoice.paidAt === undefined;
      if (!paidDateConsistent) {
        integrityProblems.push({
          code: 'R8_UNPAID_WITH_PAID_DATE',
          message: 'Invoice is marked open or void but has a paid date.',
        });
      }
    }

    const plan = plans.find((candidate) => candidate.id === invoice.planId);
    if (plan && Number.isSafeInteger(plan.pricePaise) && plan.pricePaise > 0) {
      currentPlan = plan;
    } else {
      integrityProblems.push({
        code: 'R8_PLAN_INVALID',
        message: 'Invoice plan is missing or invalid in the plans catalog.',
      });
    }
  }

  /** The action and the invoice/customer records refer to each other consistently. */
  const identityOk =
    customerPresent &&
    invoicePresent &&
    action.customerId === customer.id &&
    action.invoiceId === invoice.id &&
    invoice.customerId === customer.id;

  const label = isConcessionType(action.type) ? CONCESSION_LABELS[action.type] : null;

  // ---- Rule 1: fraud, stolen or lost card ----
  const rule1 = (): RuleFinding => {
    if (!identityOk) return notApplicable('Not evaluated until customer and invoice records are consistent.');
    const fraudPayments = context.payments.filter(
      (payment) => payment.invoiceId === invoice.id && payment.status === 'failed' && isFraudFailureCode(payment.failureCode),
    );
    if (fraudPayments.length === 0) {
      return pass('No stolen-card, lost-card or fraudulent indicator on this invoice.');
    }
    const codes = [...new Set(fraudPayments.map((payment) => String(payment.failureCode)))].join(', ');
    if (action.type === 'retry_payment' || isConcessionType(action.type)) {
      return fail('reject', [
        {
          code: 'R1_FRAUD_BLOCKED_ACTION',
          message: `Invoice has a fraud indicator (${codes}); ${action.type} is not allowed.`,
        },
      ]);
    }
    if (action.type === 'send_message') {
      const messageType = termsOf<SendMessageTerms>(action).messageType;
      if (messageType !== 'card_update_request') {
        return fail('reject', [
          {
            code: 'R1_FRAUD_MESSAGE_TYPE',
            message: `Invoice has a fraud indicator (${codes}); only a card_update_request message is allowed, not ${JSON.stringify(messageType)}.`,
          },
        ]);
      }
      return pass('Fraud indicator present; card_update_request is the only permitted message type.');
    }
    return pass(`Fraud indicator present (${codes}); human review or no action is permitted.`);
  };

  // ---- Rule 2: paid invoice cancels everything ----
  const rule2 = (): RuleFinding => {
    if (!identityOk || !statusValid || !paidDateConsistent) {
      return notApplicable('Invoice status could not be verified.');
    }
    if ((invoice.status as InvoiceStatus) === 'paid') {
      cancelPendingActions = true;
      return fail('reject', [
        {
          code: 'R2_INVOICE_PAID',
          message: 'Invoice is already paid; pending actions must be cancelled and nothing may be sent.',
        },
      ]);
    }
    return pass('Invoice is not paid.');
  };

  // ---- Rule 3: concession frequency (per customer per 12 months, per invoice) ----
  const rule3 = (): RuleFinding => {
    if (!isConcessionType(action.type) || label === null) {
      return notApplicable('Only applies to discounts, pauses and downgrades.');
    }
    if (!identityOk) return notApplicable('Not evaluated until customer and invoice records are consistent.');

    const problems: FindingFailure[] = [];
    const windowMonths = POLICY.concession.windowMonths;

    const sameKind = context.actions.filter(
      (other) =>
        isCountedOther(other) &&
        other.customerId === customer.id &&
        other.type === action.type &&
        isWithinLastMonths(other.createdAt, context.now, windowMonths),
    );
    if (sameKind.length >= POLICY.concession.maxPerCustomerPerKind) {
      problems.push({
        code: 'R3_CONCESSION_ALREADY_USED',
        message: `Customer already used a ${label} in the last ${windowMonths} months (action ${sameKind[0]?.id}).`,
      });
    }

    const onInvoice = context.actions.filter(
      (other) => isCountedOther(other) && other.invoiceId === invoice.id && isConcessionType(other.type),
    );
    if (onInvoice.length >= POLICY.concession.maxPerInvoice) {
      problems.push({
        code: 'R3_CONCESSION_ON_INVOICE',
        message: `Invoice already has a concession (action ${onInvoice[0]?.id}); at most one concession per invoice.`,
      });
    }

    if (problems.length > 0) return fail('reject', problems);
    return pass(
      `No ${label} for this customer in the last ${windowMonths} months and no other concession on this invoice.`,
    );
  };

  // ---- Rule 4: concession bounds ----
  const rule4 = (): RuleFinding => {
    if (action.type === 'offer_discount') {
      const percent = termsOf<OfferDiscountTerms>(action).percent;
      if (typeof percent !== 'number' || !Number.isFinite(percent) || percent <= 0) {
        return fail('data_hold', [
          {
            code: 'R4_INVALID_DISCOUNT_TERMS',
            message: 'Discount percentage is missing or not a positive number.',
          },
        ]);
      }
      if (percent > POLICY.discount.maxPercent) {
        return fail('reject', [
          {
            code: 'R4_DISCOUNT_TOO_HIGH',
            message: `Discount of ${percent}% exceeds the ${POLICY.discount.maxPercent}% limit.`,
          },
        ]);
      }
      return pass(`Discount of ${percent}% is within the ${POLICY.discount.maxPercent}% limit.`);
    }

    if (action.type === 'offer_pause') {
      const pauseDays = termsOf<OfferPauseTerms>(action).pauseDays;
      if (typeof pauseDays !== 'number' || !Number.isFinite(pauseDays) || !Number.isInteger(pauseDays) || pauseDays <= 0) {
        return fail('data_hold', [
          {
            code: 'R4_INVALID_PAUSE_TERMS',
            message: 'Pause length is missing or not a positive whole number of days.',
          },
        ]);
      }
      if (pauseDays > POLICY.pause.maxDays) {
        return fail('reject', [
          {
            code: 'R4_PAUSE_TOO_LONG',
            message: `Pause of ${pauseDays} days exceeds the ${POLICY.pause.maxDays}-day limit.`,
          },
        ]);
      }
      return pass(`Pause of ${pauseDays} days is within the ${POLICY.pause.maxDays}-day limit.`);
    }

    if (action.type === 'offer_downgrade') {
      if (!identityOk || !invoicePresent || currentPlan === null) {
        return notApplicable('Not evaluated until the invoice plan can be verified.');
      }
      const toPlanId = termsOf<OfferDowngradeTerms>(action).toPlanId;
      if (typeof toPlanId !== 'string' || toPlanId.length === 0) {
        return fail('data_hold', [
          { code: 'R4_INVALID_DOWNGRADE_TERMS', message: 'Downgrade target plan is missing.' },
        ]);
      }
      const target = plans.find((plan) => plan.id === toPlanId);
      if (!target || !Number.isSafeInteger(target.pricePaise) || target.pricePaise <= 0) {
        return fail('reject', [
          {
            code: 'R4_DOWNGRADE_PLAN_NOT_IN_CATALOG',
            message: `Target plan ${JSON.stringify(toPlanId)} is not in the plans catalog.`,
          },
        ]);
      }
      if (target.pricePaise >= currentPlan.pricePaise) {
        return fail('reject', [
          {
            code: 'R4_DOWNGRADE_NOT_CHEAPER',
            message: `Target plan ${target.name} (${formatPaise(target.pricePaise)}) is not cheaper than the current plan ${currentPlan.name} (${formatPaise(currentPlan.pricePaise)}).`,
          },
        ]);
      }
      return pass(
        `Downgrade from ${currentPlan.name} to ${target.name} (${formatPaise(target.pricePaise)}) is to a cheaper plan in the catalog.`,
      );
    }

    return notApplicable('Only applies to discounts, pauses and downgrades.');
  };

  // ---- Rule 5: human approval thresholds ----
  const rule5 = (): RuleFinding => {
    if (!isConcessionType(action.type)) {
      return notApplicable('Only applies to discounts, pauses and downgrades.');
    }
    if (!identityOk || !invoicePresent || !amountValid) {
      return notApplicable('Not evaluated until the invoice amount can be verified.');
    }

    const reasons: string[] = [];
    if (action.type === 'offer_discount') {
      const percent = termsOf<OfferDiscountTerms>(action).percent;
      if (typeof percent === 'number' && Number.isFinite(percent) && percent > 0) {
        const discountPaise = percentOfPaise(invoice.amountPaise, percent);
        if (discountPaise > POLICY.discount.approvalAbovePaise) {
          reasons.push(
            `Discount of ${formatPaise(discountPaise)} is above ${formatPaise(POLICY.discount.approvalAbovePaise)}`,
          );
        }
      }
    }
    if (invoice.amountPaise >= POLICY.highValueInvoicePaise) {
      reasons.push(
        `Invoice amount ${formatPaise(invoice.amountPaise)} is ${formatPaise(POLICY.highValueInvoicePaise)} or more`,
      );
    }
    if (reasons.length === 0) {
      return pass('Concession is below the human approval thresholds.');
    }

    const grant = findMatchingGrant(action, context.approvals);
    if (grant) {
      satisfiedApprovalId = grant.id;
      return pass(`Human approval ${grant.id} on file for this action, key and exact terms.`);
    }
    return fail('approval_required', [
      {
        code: 'R5_APPROVAL_REQUIRED',
        message: `${reasons.join('; ')}; human approval required.`,
      },
    ]);
  };

  // ---- Rule 6: retry cap and spacing ----
  const rule6 = (): RuleFinding => {
    if (action.type !== 'retry_payment') {
      return notApplicable('Only applies to payment retries.');
    }
    if (!identityOk) return notApplicable('Not evaluated until customer and invoice records are consistent.');

    const retryAt = termsOf<RetryPaymentTerms>(action).retryAt;
    if (!isValidIso(retryAt)) {
      return fail('data_hold', [
        { code: 'R6_INVALID_RETRY_TERMS', message: 'Retry time is missing or not a valid ISO-8601 timestamp.' },
      ]);
    }

    const priorRetries = context.actions.filter(
      (other) => isCountedOther(other) && other.type === 'retry_payment' && other.invoiceId === invoice.id,
    );

    // Validate earlier retry data first: inconsistent data is a data hold, not a rejection.
    const priorTimes: Array<{ id: string; retryAt: string; ms: number }> = [];
    for (const prior of priorRetries) {
      const priorRetryAt = termsOf<RetryPaymentTerms>(prior).retryAt;
      if (!isValidIso(priorRetryAt)) {
        return fail('data_hold', [
          {
            code: 'R6_PRIOR_RETRY_DATA_INVALID',
            message: `Earlier retry action ${prior.id} has an invalid scheduled time; fix the data before retrying.`,
          },
        ]);
      }
      priorTimes.push({ id: prior.id, retryAt: priorRetryAt, ms: parseIso(priorRetryAt) });
    }

    const problems: FindingFailure[] = [];
    if (priorRetries.length >= POLICY.retry.maxPerInvoice) {
      problems.push({
        code: 'R6_RETRY_LIMIT',
        message: `Invoice already has ${priorRetries.length} retries; the maximum is ${POLICY.retry.maxPerInvoice}.`,
      });
    }

    const spacingMs = POLICY.retry.minSpacingHours * HOUR_MS;
    const newRetryMs = parseIso(retryAt);
    for (const prior of priorTimes) {
      if (Math.abs(newRetryMs - prior.ms) < spacingMs) {
        problems.push({
          code: 'R6_RETRY_SPACING',
          message: `Retry at ${retryAt} is less than ${POLICY.retry.minSpacingHours} hours from earlier retry ${prior.id} at ${prior.retryAt}.`,
        });
      }
    }

    if (problems.length > 0) return fail('reject', problems);
    return pass(
      `${priorRetries.length} of ${POLICY.retry.maxPerInvoice} retries used; at least ${POLICY.retry.minSpacingHours} hours from any earlier retry.`,
    );
  };

  // ---- Rule 7: message types and spacing ----
  const rule7 = (): RuleFinding => {
    if (action.type !== 'send_message') {
      return notApplicable('Only applies to customer messages.');
    }
    if (!customerPresent || action.customerId !== customer.id) {
      return notApplicable('Not evaluated until the customer record is consistent.');
    }

    const problems: FindingFailure[] = [];
    const messageType: unknown = termsOf<SendMessageTerms>(action).messageType;
    if (!isMessageType(messageType) || !(POLICY.message.allowedTypes as readonly string[]).includes(messageType)) {
      problems.push({
        code: 'R7_INVALID_MESSAGE_TYPE',
        message: `Message type ${JSON.stringify(messageType)} is not one of the allowed templates (${POLICY.message.allowedTypes.join(', ')}).`,
      });
    }

    const priorMessageTimes: string[] = [];
    for (const outreach of context.outreach) {
      if (outreach.customerId === customer.id && outreach.actionId !== action.id && isValidIso(outreach.sentAt)) {
        priorMessageTimes.push(outreach.sentAt);
      }
    }
    for (const other of context.actions) {
      if (
        isCountedOther(other) &&
        other.type === 'send_message' &&
        other.customerId === customer.id &&
        isValidIso(other.createdAt)
      ) {
        priorMessageTimes.push(other.createdAt);
      }
    }

    const spacingMs = POLICY.message.minSpacingHours * HOUR_MS;
    const tooClose = priorMessageTimes.find((sentAt) => Math.abs(nowMs - parseIso(sentAt)) < spacingMs);
    if (tooClose !== undefined) {
      problems.push({
        code: 'R7_MESSAGE_SPACING',
        message: `Message to this customer at ${toIso(parseIso(tooClose))} is less than ${POLICY.message.minSpacingHours} hours from now; at most one message per ${POLICY.message.minSpacingHours} hours.`,
      });
    }

    if (problems.length > 0) return fail('reject', problems);
    return pass(
      `Message type ${String(messageType)} is allowed and no message to this customer falls within ${POLICY.message.minSpacingHours} hours.`,
    );
  };

  // ---- Rule 8: invoice data integrity ----
  const rule8 = (): RuleFinding => {
    if (integrityProblems.length > 0) return fail('data_hold', integrityProblems);
    return pass('Customer, invoice, plan and paid state are present and consistent.');
  };

  // ---- Rule 9: unique idempotency key ----
  const rule9 = (): RuleFinding => {
    const key: unknown = action.idempotencyKey;
    if (typeof key !== 'string' || key.trim().length === 0) {
      return fail('data_hold', [
        { code: 'R9_MISSING_IDEMPOTENCY_KEY', message: 'Action has no idempotency key.' },
      ]);
    }
    const duplicate = context.actions.find((other) => other.id !== action.id && other.idempotencyKey === key);
    if (duplicate) {
      return fail('reject', [
        {
          code: 'R9_DUPLICATE_IDEMPOTENCY_KEY',
          message: `Idempotency key ${key} is already used by action ${duplicate.id}.`,
        },
      ]);
    }
    return pass(`Idempotency key ${key} is unique.`);
  };

  // Evaluate every rule in specification order, then combine by priority.
  record(1, rule1());
  record(2, rule2());
  record(3, rule3());
  record(4, rule4());
  record(5, rule5());
  record(6, rule6());
  record(7, rule7());
  record(8, rule8());
  record(9, rule9());

  let outcome: CheckOutcome = 'pass';
  for (const check of checks) {
    if (OUTCOME_PRIORITY[check.outcome] > OUTCOME_PRIORITY[outcome]) {
      outcome = check.outcome;
    }
  }

  return {
    outcome: outcome === 'not_applicable' ? 'pass' : outcome,
    checks,
    failures,
    cancelPendingActions,
    satisfiedApprovalId,
  };
}

/**
 * Convenience wrapper for callers that only need the worst outcome of a
 * kernel result. Kept tiny so the kernel stays a single pure function.
 */
export function outcomeAllowsDispatch(outcome: KernelOutcome): boolean {
  return outcome === 'pass';
}
