import type { ActionStatus, ActionType, CloseReason, PaymentSource } from './types.ts';

/**
 * Recovery classification (approved clarification).
 *
 * - recovered: the invoice was paid by a successful retry_payment action that
 *   was committed through safe commit + the dispatcher (a recovery payment).
 * - externally_recovered: the invoice was paid by a payment that did not come
 *   from a retry action, after at least one committed customer-facing recovery
 *   intervention (retry attempt, message, discount, pause or downgrade).
 * - already_paid: paid externally without any committed recovery intervention
 *   (for example the customer paid before commit); never counted as recovered.
 * - no_action: case closed with no action needed / permitted, invoice unpaid.
 * - not_recovered: closed without payment.
 *
 * The classification is derived from preserved event history: payments.source
 * + payments.action_id (which action produced the attempt), the committed
 * actions of the case, and cases.close_reason (written once at settlement,
 * never rewritten for already-closed cases).
 */

/** Customer-facing actions that count as a recovery intervention. Internal tasks (human_review) do not. */
export const RECOVERY_INTERVENTION_TYPES = [
  'retry_payment',
  'send_message',
  'offer_discount',
  'offer_pause',
  'offer_downgrade',
] as const satisfies readonly ActionType[];

export function isRecoveryInterventionType(type: ActionType): boolean {
  return (RECOVERY_INTERVENTION_TYPES as readonly string[]).includes(type);
}

export interface RecoveryPaymentEvidence {
  paymentId: string;
  source: PaymentSource;
  actionId: string | null;
  amountPaise: number;
  attemptedAt: string;
}

export interface RecoveryActionEvidence {
  id: string;
  type: ActionType;
  status: ActionStatus;
}

export interface RecoveryEvidence {
  invoiceStatus: string | null;
  /** Latest succeeded payment on the invoice (if any), with its source and linked action. */
  succeededPayment: RecoveryPaymentEvidence | null;
  /** True when succeededPayment came from a committed retry_payment action of this case. */
  paidByCommittedRetry: boolean;
  /** Committed customer-facing recovery interventions of this case. */
  interventions: Array<{ actionId: string; type: ActionType }>;
  actions: RecoveryActionEvidence[];
}

export function classifyRecovery(evidence: RecoveryEvidence): CloseReason {
  const { invoiceStatus, succeededPayment, paidByCommittedRetry, interventions, actions } = evidence;

  if (invoiceStatus !== 'paid') {
    if (actions.length === 0 || actions.every((action) => action.type === 'no_action')) {
      return 'no_action';
    }
    return 'not_recovered';
  }

  if (succeededPayment && paidByCommittedRetry) return 'recovered';
  if (interventions.length > 0) return 'externally_recovered';
  return 'already_paid';
}

export function describeRecoveryClassification(
  classification: CloseReason,
  evidence: RecoveryEvidence,
): string {
  switch (classification) {
    case 'recovered':
      return `Recovered: invoice ${evidence.invoiceStatus} after a successful committed retry payment (${evidence.succeededPayment?.paymentId ?? 'unknown payment'}).`;
    case 'externally_recovered':
      return `Externally recovered: invoice ${evidence.invoiceStatus} via ${evidence.succeededPayment ? `payment ${evidence.succeededPayment.paymentId} (${evidence.succeededPayment.source})` : 'an external payment'} after committed intervention(s) ${evidence.interventions.map((entry) => `${entry.type}:${entry.actionId}`).join(', ')}.`;
    case 'already_paid':
      return `Already paid externally without any committed recovery intervention (payment ${evidence.succeededPayment?.paymentId ?? 'unknown'}, source ${evidence.succeededPayment?.source ?? 'unknown'}).`;
    case 'no_action':
      return 'Closed with no recovery action; invoice is unpaid.';
    case 'not_recovered':
      return 'Closed without payment and without a successful recovery.'
  }
}
