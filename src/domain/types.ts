/**
 * Shared domain constants and union types.
 *
 * Everything here is plain data: no database, no AI, no I/O. Keeping the
 * vocabulary in one file lets the schema, seed, kernel, orchestrator and UI
 * agree on the exact string literals stored in PostgreSQL CHECK constraints.
 */

export const ACTION_TYPES = [
  'retry_payment',
  'send_message',
  'offer_discount',
  'offer_pause',
  'offer_downgrade',
  'human_review',
  'no_action',
] as const;

export type ActionType = (typeof ACTION_TYPES)[number];

export const CONCESSION_TYPES = ['offer_discount', 'offer_pause', 'offer_downgrade'] as const;

export type ConcessionType = (typeof CONCESSION_TYPES)[number];

export function isConcessionType(type: ActionType): type is ConcessionType {
  return (CONCESSION_TYPES as readonly string[]).includes(type);
}

export const ACTION_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'held',
  'needs_reconciliation',
  'committed',
  'cancelled',
] as const;

export type ActionStatus = (typeof ACTION_STATUSES)[number];

export const MESSAGE_TYPES = [
  'payment_reminder',
  'card_update_request',
  'discount_offer',
  'plan_change_offer',
] as const;

export type MessageType = (typeof MESSAGE_TYPES)[number];

export function isMessageType(value: unknown): value is MessageType {
  return typeof value === 'string' && (MESSAGE_TYPES as readonly string[]).includes(value);
}

/** Fraud indicators from the payment processor. Any of these forbids retries and concessions. */
export const FRAUD_FAILURE_CODES = ['stolen_card', 'lost_card', 'fraudulent'] as const;

/** Payment failure codes the demo can seed. */
export const FAILURE_CODES = [
  'insufficient_funds',
  'card_declined',
  'expired_card',
  'processing_error',
  'stolen_card',
  'lost_card',
  'fraudulent',
] as const;

export type FailureCode = (typeof FAILURE_CODES)[number];

export const INVOICE_STATUSES = ['open', 'paid', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const PAYMENT_STATUSES = ['failed', 'succeeded', 'pending'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/**
 * Where a payment attempt came from (event history for recovery classification):
 * - initial_attempt: seeded / original subscription billing attempt
 * - retry: a retry_payment action executed through the billing adapter (linked via action_id)
 * - external: the customer paid outside the recovery flow ("Customer just paid")
 */
export const PAYMENT_SOURCES = ['initial_attempt', 'retry', 'external'] as const;
export type PaymentSource = (typeof PAYMENT_SOURCES)[number];

/** Terminal case classifications (cases.close_reason). */
export const CLOSE_REASONS = [
  'recovered',
  'externally_recovered',
  'already_paid',
  'no_action',
  'not_recovered',
] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

export const CASE_STATUSES = ['open', 'awaiting_review', 'held', 'closed'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export const KERNEL_OUTCOMES = ['pass', 'approval_required', 'data_hold', 'reject'] as const;
export type KernelOutcome = (typeof KERNEL_OUTCOMES)[number];

export const APPROVAL_SCOPES = ['approval_required', 'verifier_hold'] as const;
export type ApprovalScope = (typeof APPROVAL_SCOPES)[number];

export const APPROVAL_DECISIONS = ['approved', 'rejected'] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

export const VERIFIER_VERDICTS = ['approved', 'rejected', 'held'] as const;
export type VerifierVerdict = (typeof VERIFIER_VERDICTS)[number];

export const ACTION_SOURCES = ['grok', 'mock', 'injected', 'seed'] as const;
export type ActionSource = (typeof ACTION_SOURCES)[number];

export const OUTBOX_STATUSES = ['pending', 'dispatched', 'needs_reconciliation', 'cancelled'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const REVIEW_TASK_STATUSES = ['open', 'approved', 'rejected', 'resolved', 'cancelled'] as const;
export type ReviewTaskStatus = (typeof REVIEW_TASK_STATUSES)[number];

/**
 * Why a human review task exists.
 * - approval_required / verifier_hold: decidable by a human grant (approve or reject).
 * - agent_recommended_review: a follow-up task requested by an approved human_review action; never gates anything.
 * - everything else: a blocking hold that needs a data fix, rerun or manual follow-up (no approval possible).
 */
export const REVIEW_TASK_REASONS = [
  'approval_required',
  'verifier_hold',
  'agent_recommended_review',
  'data_hold',
  'research_tool_failure',
  'model_not_configured',
  'analysis_model_failure',
  'analysis_invalid_output',
  'verifier_model_failure',
  'verifier_invalid_output',
  'model_call_cap',
  'approval_not_effective',
  'analysis_exhausted',
  'dispatch_failed',
] as const;
export type ReviewTaskReason = (typeof REVIEW_TASK_REASONS)[number];

/** Task reasons a human may approve or reject (a grant can satisfy only these). */
export const APPROVAL_TASK_REASONS = ['approval_required', 'verifier_hold'] as const;
export type ApprovalTaskReason = (typeof APPROVAL_TASK_REASONS)[number];

/** Task reasons that never block the case from closing. */
export const NON_BLOCKING_TASK_REASONS = ['agent_recommended_review'] as const;

export function isApprovalTaskReason(reason: string): reason is ApprovalTaskReason {
  return (APPROVAL_TASK_REASONS as readonly string[]).includes(reason);
}

export function isNonBlockingTaskReason(reason: string): boolean {
  return (NON_BLOCKING_TASK_REASONS as readonly string[]).includes(reason);
}

/** Which action statuses count against policy limits (rejected and cancelled never count). */
export const COUNTED_ACTION_STATUSES = [
  'pending',
  'approved',
  'held',
  'needs_reconciliation',
  'committed',
] as const satisfies readonly ActionStatus[];

/** Statuses from which an action can still be cancelled (e.g. when the invoice gets paid). */
export const CANCELLABLE_ACTION_STATUSES = [
  'pending',
  'approved',
  'held',
  'needs_reconciliation',
] as const satisfies readonly ActionStatus[];

/** Base currency of the single demo tenant. Money is always stored as integer paise. */
export const CURRENCY = 'INR';
