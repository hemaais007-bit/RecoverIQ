import type { ActionSource, ActionType } from './types.ts';
import type { ActionTerms } from './policy/terms.ts';
import { isScenarioKey, SCENARIOS } from './scenarios.ts';

/**
 * Human-readable labels shared by server DTOs and UI components.
 * Client-safe: no Node imports, no database access.
 */

export function sourceLabel(source: ActionSource): string {
  switch (source) {
    case 'injected':
      return 'Injected unsafe recommendation (demo)';
    case 'grok':
      return 'Grok recommendation';
    case 'mock':
      return 'Mock model';
    case 'seed':
      return 'Seeded history';
  }
}

export type ModelBadge = 'mock' | 'grok' | 'injected' | 'seed' | 'none';

export function modelBadgeText(badge: ModelBadge): string {
  switch (badge) {
    case 'mock':
      return 'Mock model';
    case 'grok':
      return 'Grok';
    case 'injected':
      return 'Injected recommendation only';
    case 'seed':
      return 'Seeded history';
    case 'none':
      return 'No model output';
  }
}

export function actionTypeLabel(type: ActionType): string {
  switch (type) {
    case 'retry_payment':
      return 'Retry payment';
    case 'send_message':
      return 'Send message';
    case 'offer_discount':
      return 'Offer discount';
    case 'offer_pause':
      return 'Offer pause';
    case 'offer_downgrade':
      return 'Offer downgrade';
    case 'human_review':
      return 'Human review';
    case 'no_action':
      return 'No action';
  }
}

export function messageTypeLabel(messageType: string): string {
  switch (messageType) {
    case 'payment_reminder':
      return 'Payment reminder';
    case 'card_update_request':
      return 'Card update request';
    case 'discount_offer':
      return 'Discount offer';
    case 'plan_change_offer':
      return 'Plan change offer';
    default:
      return messageType;
  }
}

export function termsSummary(terms: ActionTerms): string {
  switch (terms.type) {
    case 'retry_payment':
      return `Retry at ${terms.retryAt}`;
    case 'send_message':
      return `Message: ${messageTypeLabel(terms.messageType)}`;
    case 'offer_discount':
      return `${terms.percent}% discount`;
    case 'offer_pause':
      return `${terms.pauseDays}-day pause`;
    case 'offer_downgrade':
      return `Downgrade to ${terms.toPlanId}`;
    case 'human_review':
      return 'Create a review task';
    case 'no_action':
      return 'No action';
  }
}

export function closeReasonLabel(reason: string | null): string {
  switch (reason) {
    case 'recovered':
      return 'Recovered';
    case 'externally_recovered':
      return 'Externally recovered';
    case 'already_paid':
      return 'Already paid (no intervention)';
    case 'no_action':
      return 'No action';
    case 'not_recovered':
      return 'Not recovered';
    default:
      return reason ?? 'Open';
  }
}

export function closeReasonDescription(reason: string | null): string {
  switch (reason) {
    case 'recovered':
      return 'Invoice paid by a successful retry payment made by the recovery flow. Counts as recovered revenue and in the recovery rate.';
    case 'externally_recovered':
      return 'Invoice paid externally after a committed recovery intervention. Reported separately from recovered revenue.';
    case 'already_paid':
      return 'Invoice paid externally without any committed recovery intervention. Excluded from the recovery rate.';
    case 'no_action':
      return 'Case closed without a recovery payment; the invoice remains unpaid.';
    case 'not_recovered':
      return 'Case closed without payment after recovery was attempted or rejected.';
    default:
      return 'Case is still active.';
  }
}

export function scenarioLabel(key: string | null): string {
  if (key && isScenarioKey(key)) return SCENARIOS[key].title;
  return key ? key : 'Custom / seeded case';
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'pending':
      return 'Pending';
    case 'approved':
      return 'Approved';
    case 'rejected':
      return 'Rejected';
    case 'held':
      return 'Held';
    case 'needs_reconciliation':
      return 'Needs reconciliation';
    case 'committed':
      return 'Committed';
    case 'cancelled':
      return 'Cancelled';
    case 'open':
      return 'Open';
    case 'awaiting_review':
      return 'Awaiting review';
    case 'closed':
      return 'Closed';
    case 'dispatched':
      return 'Dispatched';
    case 'approved_review':
      return 'Approved';
    case 'resolved':
      return 'Resolved';
    default:
      return status.replaceAll('_', ' ');
  }
}

export function outcomeLabel(outcome: string): string {
  switch (outcome) {
    case 'pass':
      return 'Pass';
    case 'approval_required':
      return 'Approval required';
    case 'data_hold':
      return 'Data hold';
    case 'reject':
      return 'Reject';
    case 'not_applicable':
      return 'Not applicable';
    case 'fail':
      return 'Fail';
    default:
      return outcome.replaceAll('_', ' ');
  }
}
