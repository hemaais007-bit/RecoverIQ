/**
 * Fixture builders for policy kernel tests. Pure data: no database, no AI.
 */

import type {
  PolicyAction,
  PolicyApprovalGrant,
  PolicyContext,
  PolicyInvoice,
  PolicyPayment,
  PolicyPlan,
} from '../../src/domain/policy/kernel.ts';
import { hashActionTerms, makeIdempotencyKey, type ActionTerms } from '../../src/domain/policy/terms.ts';
import type { ActionStatus, ActionType, ApprovalDecision, ApprovalScope } from '../../src/domain/types.ts';

export const NOW = '2026-12-30T10:00:00.000Z';

export const PLANS: PolicyPlan[] = [
  { id: 'plan_starter', name: 'Starter', pricePaise: 49_900 },
  { id: 'plan_growth', name: 'Growth', pricePaise: 149_900 },
  { id: 'plan_scale', name: 'Scale', pricePaise: 499_900 },
  { id: 'plan_enterprise', name: 'Enterprise', pricePaise: 2_999_900 },
];

export function makeAction(
  id: string,
  terms: ActionTerms,
  overrides: Partial<Omit<PolicyAction, 'id' | 'terms' | 'type'>> & { type?: ActionType } = {},
): PolicyAction {
  return {
    id,
    customerId: 'cus_test',
    invoiceId: 'inv_test',
    status: 'pending',
    idempotencyKey: makeIdempotencyKey(id),
    createdAt: NOW,
    ...overrides,
    type: overrides.type ?? terms.type,
    terms,
  };
}

export function makeInvoice(overrides: Partial<PolicyInvoice> = {}): PolicyInvoice {
  return {
    id: 'inv_test',
    customerId: 'cus_test',
    planId: 'plan_growth',
    amountPaise: 149_900,
    currency: 'INR',
    status: 'open',
    paidAt: null,
    dueAt: '2026-12-29T10:00:00.000Z',
    ...overrides,
  };
}

export function makePayment(overrides: Partial<PolicyPayment> = {}): PolicyPayment {
  return {
    id: 'pay_test',
    invoiceId: 'inv_test',
    status: 'failed',
    failureCode: 'insufficient_funds',
    attemptedAt: '2026-12-29T10:00:00.000Z',
    ...overrides,
  };
}

export function makeContext(overrides: Partial<PolicyContext> = {}): PolicyContext {
  return {
    now: NOW,
    customer: { id: 'cus_test', name: 'Test Customer', email: 'test@example.com' },
    invoice: makeInvoice(),
    payments: [makePayment()],
    plans: PLANS,
    actions: [],
    outreach: [],
    approvals: [],
    ...overrides,
  };
}

/** A prior action in the ledger, used to test limits and self-exclusion. */
export function priorAction(
  id: string,
  type: ActionType,
  terms: ActionTerms,
  status: ActionStatus,
  overrides: Partial<Omit<PolicyAction, 'id' | 'type' | 'terms' | 'status'>> = {},
): PolicyAction {
  return makeAction(id, terms, { status, ...overrides });
}

/** A valid grant for the action's current id, key, terms and scope. */
export function makeGrant(
  action: PolicyAction,
  overrides: Partial<PolicyApprovalGrant> = {},
): PolicyApprovalGrant {
  return {
    id: 'grant_test',
    actionId: action.id,
    idempotencyKey: action.idempotencyKey,
    termsHash: hashActionTerms(action.terms),
    scope: 'approval_required',
    decision: 'approved',
    ...overrides,
  };
}

export function grantWith(
  action: PolicyAction,
  overrides: { scope?: ApprovalScope; decision?: ApprovalDecision } = {},
): PolicyApprovalGrant {
  return makeGrant(action, overrides);
}
