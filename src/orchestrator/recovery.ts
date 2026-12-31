import type { Db } from '../db/schema.ts';
import { CLOSE_REASONS, type CloseReason, type PaymentSource } from '../domain/types.ts';
import {
  classifyRecovery,
  isRecoveryInterventionType,
  type RecoveryEvidence,
  type RecoveryPaymentEvidence,
} from '../domain/recovery.ts';

/**
 * Loads the preserved event history for a case and classifies its recovery
 * outcome. Used when a case closes (settlement) and available to the UI /
 * dashboard so the classification basis is always inspectable.
 */
export async function loadRecoveryEvidence(
  db: Db,
  input: { caseId: string; invoiceId: string },
): Promise<RecoveryEvidence> {
  const invoice = await db
    .selectFrom('invoices')
    .select(['id', 'status'])
    .where('id', '=', input.invoiceId)
    .executeTakeFirst();
  const payments = await db
    .selectFrom('payments')
    .selectAll()
    .where('invoice_id', '=', input.invoiceId)
    .orderBy('attempted_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  const actions = await db
    .selectFrom('proposed_actions')
    .select(['id', 'type', 'status'])
    .where('case_id', '=', input.caseId)
    .execute();

  const succeeded = payments.filter((payment) => payment.status === 'succeeded');
  const latestSucceeded = succeeded[0] ?? null;
  const succeededPayment: RecoveryPaymentEvidence | null = latestSucceeded
    ? {
        paymentId: latestSucceeded.id,
        source: latestSucceeded.source as PaymentSource,
        actionId: latestSucceeded.action_id,
        amountPaise: latestSucceeded.amount_paise,
        attemptedAt: latestSucceeded.attempted_at,
      }
    : null;

  const committedRetryIds = new Set(
    actions
      .filter((action) => action.type === 'retry_payment' && action.status === 'committed')
      .map((action) => action.id),
  );
  const paidByCommittedRetry = Boolean(
    latestSucceeded &&
      latestSucceeded.source === 'retry' &&
      latestSucceeded.action_id !== null &&
      committedRetryIds.has(latestSucceeded.action_id),
  );

  const interventions = actions
    .filter((action) => action.status === 'committed' && isRecoveryInterventionType(action.type))
    .map((action) => ({ actionId: action.id, type: action.type }));

  return {
    invoiceStatus: invoice?.status ?? null,
    succeededPayment,
    paidByCommittedRetry,
    interventions,
    actions: actions.map((action) => ({ id: action.id, type: action.type, status: action.status })),
  };
}

export async function classifyCaseRecovery(
  db: Db,
  input: { caseId: string; invoiceId: string },
): Promise<{ evidence: RecoveryEvidence; classification: ReturnType<typeof classifyRecovery> }> {
  const evidence = await loadRecoveryEvidence(db, input);
  return { evidence, classification: classifyRecovery(evidence) };
}


export interface RecoverySummary {
  closedCases: number;
  byClassification: Record<CloseReason, number>;
  /** Recovered via a successful recovery (retry) payment / all closed cases. 0 when there are no closed cases. */
  recoveryRate: number;
  /** Invoice value of recovered cases (successful retry payment). */
  recoveredRevenuePaise: number;
  /** Invoice value of externally recovered cases, kept separate from recovered revenue. */
  externallyRecoveredRevenuePaise: number;
  awaitingReviewCases: number;
  blockedCases: number;
}

/**
 * Recovery metrics derived strictly from stored case rows and classifications.
 * Payments without a committed intervention close as already_paid and never
 * enter the recovery rate; externally recovered cases are reported separately.
 */
export async function getRecoverySummary(db: Db): Promise<RecoverySummary> {
  const cases = await db
    .selectFrom('cases')
    .innerJoin('invoices', 'invoices.id', 'cases.invoice_id')
    .select(['cases.status', 'cases.close_reason', 'invoices.amount_paise'])
    .execute();

  const byClassification = Object.fromEntries(CLOSE_REASONS.map((reason) => [reason, 0])) as Record<CloseReason, number>;
  let closedCases = 0;
  let recoveredRevenuePaise = 0;
  let externallyRecoveredRevenuePaise = 0;
  let awaitingReviewCases = 0;
  let blockedCases = 0;

  for (const row of cases) {
    if (row.status === 'awaiting_review') awaitingReviewCases += 1;
    if (row.status === 'held') blockedCases += 1;
    if (row.status !== 'closed') continue;
    closedCases += 1;
    const reason = (row.close_reason ?? 'not_recovered') as CloseReason;
    if ((CLOSE_REASONS as readonly string[]).includes(reason)) {
      byClassification[reason] += 1;
    } else {
      byClassification.not_recovered += 1;
    }
    if (reason === 'recovered') recoveredRevenuePaise += row.amount_paise;
    if (reason === 'externally_recovered') externallyRecoveredRevenuePaise += row.amount_paise;
  }

  return {
    closedCases,
    byClassification,
    recoveryRate: closedCases === 0 ? 0 : byClassification.recovered / closedCases,
    recoveredRevenuePaise,
    externallyRecoveredRevenuePaise,
    awaitingReviewCases,
    blockedCases,
  };
}
