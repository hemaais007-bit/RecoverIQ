import type {
  CustomersTable,
  DossierFact,
  InvoicesTable,
  PaymentsTable,
  PlansTable,
  ProposedActionsTable,
} from '../db/schema.ts';
import type { OutreachMessage } from '../tools/read-tools.ts';
import { POLICY } from './policy/config.ts';
import { isConcessionType } from './types.ts';
import { isWithinLastMonths } from './time.ts';

/**
 * Evidence dossier. Research is plain deterministic code: it reads customer,
 * invoice, payment history, outreach, concession history and plans through the
 * read tools and turns them into facts with stable ids (E1..E8). The analysis
 * model and the verifier may only refer to these ids.
 */

export const EVIDENCE_IDS = ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8'] as const;
export type EvidenceId = (typeof EVIDENCE_IDS)[number];

export interface CustomerFactValue {
  customerId: string;
  name: string;
  email: string;
}

export interface InvoiceFactValue {
  invoiceId: string;
  planId: string;
  planName: string | null;
  amountPaise: number;
  currency: string;
  status: string;
  dueAt: string;
  paidAt: string | null;
}

export interface FailureFactValue {
  paymentId: string | null;
  failureCode: string | null;
  attemptedAt: string | null;
  failedAttemptsOnInvoice: number;
}

export interface HistoryFactValue {
  customerSucceededPayments: number;
  customerFailedPayments: number;
  invoiceFailedAttempts: number;
  invoiceSucceededPayments: number;
  priorRetriesOnInvoice: number;
  retriesRemaining: number;
  lastRetryAt: string | null;
}

export interface OutreachFactValue {
  messagesSent: number;
  lastMessageAt: string | null;
  messageTypes: string[];
}

export interface ConcessionFactValue {
  windowMonths: number;
  discountsInWindow: number;
  pausesInWindow: number;
  downgradesInWindow: number;
  concessionsOnInvoice: number;
}

export interface PlansFactValue {
  currentPlanId: string | null;
  currentPlanName: string | null;
  currentPlanPricePaise: number | null;
  cheaperPlans: Array<{ id: string; name: string; pricePaise: number }>;
}

export interface RiskFactValue {
  fraudIndicator: boolean;
  fraudCodes: string[];
  failureCode: string | null;
}

export interface DossierInput {
  customer: CustomersTable;
  invoice: InvoicesTable;
  plans: PlansTable[];
  /** All payments for the customer (any invoice). */
  customerPayments: PaymentsTable[];
  outreach: OutreachMessage[];
  /** All proposed actions for the customer (any case, any status). */
  customerActions: ProposedActionsTable[];
  now: string;
}

const COUNTED: ReadonlySet<string> = new Set(POLICY.countedStatuses);

export function buildDossierFacts(input: DossierInput): DossierFact[] {
  const { customer, invoice, plans, now } = input;

  const currentPlan = plans.find((p) => p.id === invoice.plan_id) ?? null;
  const cheaperPlans = plans
    .filter((p) => currentPlan !== null && p.price_paise < currentPlan.price_paise)
    .sort((a, b) => a.price_paise - b.price_paise || a.id.localeCompare(b.id))
    .map((p) => ({ id: p.id, name: p.name, pricePaise: p.price_paise }));

  const invoicePayments = input.customerPayments
    .filter((p) => p.invoice_id === invoice.id)
    .sort((a, b) => b.attempted_at.localeCompare(a.attempted_at) || b.id.localeCompare(a.id));
  const failedOnInvoice = invoicePayments.filter((p) => p.status === 'failed');
  const latestFailure = failedOnInvoice[0] ?? null;
  const invoiceSucceeded = invoicePayments.filter((p) => p.status === 'succeeded').length;

  const priorRetries = input.customerActions
    .filter(
      (a) => a.invoice_id === invoice.id && a.type === 'retry_payment' && COUNTED.has(a.status),
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
  const lastRetryAt = priorRetries[0]?.created_at ?? null;
  const retriesRemaining = Math.max(0, POLICY.retry.maxPerInvoice - priorRetries.length);

  const customerSucceeded = input.customerPayments.filter((p) => p.status === 'succeeded').length;
  const customerFailed = input.customerPayments.filter((p) => p.status === 'failed').length;

  const sortedOutreach = [...input.outreach].sort(
    (a, b) => a.sentAt.localeCompare(b.sentAt) || a.outboxId.localeCompare(b.outboxId),
  );
  const lastMessageAt = sortedOutreach[sortedOutreach.length - 1]?.sentAt ?? null;
  const messageTypes = [...new Set(sortedOutreach.map((m) => m.messageType))];

  const inWindow = input.customerActions.filter(
    (a) =>
      COUNTED.has(a.status) &&
      isConcessionType(a.type) &&
      isWithinLastMonths(a.created_at, now, POLICY.concession.windowMonths),
  );
  const discountsInWindow = inWindow.filter((a) => a.type === 'offer_discount').length;
  const pausesInWindow = inWindow.filter((a) => a.type === 'offer_pause').length;
  const downgradesInWindow = inWindow.filter((a) => a.type === 'offer_downgrade').length;
  const concessionsOnInvoice = input.customerActions.filter(
    (a) => a.invoice_id === invoice.id && COUNTED.has(a.status) && isConcessionType(a.type),
  ).length;

  const failureCode = latestFailure?.failure_code ?? null;
  const fraudCodes =
    failureCode && (POLICY.fraudFailureCodes as readonly string[]).includes(failureCode)
      ? [failureCode]
      : [];

  const e1: CustomerFactValue = {
    customerId: customer.id,
    name: customer.name,
    email: customer.email,
  };
  const e2: InvoiceFactValue = {
    invoiceId: invoice.id,
    planId: invoice.plan_id,
    planName: currentPlan?.name ?? null,
    amountPaise: invoice.amount_paise,
    currency: invoice.currency,
    status: invoice.status,
    dueAt: invoice.due_at,
    paidAt: invoice.paid_at,
  };
  const e3: FailureFactValue = {
    paymentId: latestFailure?.id ?? null,
    failureCode,
    attemptedAt: latestFailure?.attempted_at ?? null,
    failedAttemptsOnInvoice: failedOnInvoice.length,
  };
  const e4: HistoryFactValue = {
    customerSucceededPayments: customerSucceeded,
    customerFailedPayments: customerFailed,
    invoiceFailedAttempts: failedOnInvoice.length,
    invoiceSucceededPayments: invoiceSucceeded,
    priorRetriesOnInvoice: priorRetries.length,
    retriesRemaining,
    lastRetryAt,
  };
  const e5: OutreachFactValue = {
    messagesSent: sortedOutreach.length,
    lastMessageAt,
    messageTypes,
  };
  const e6: ConcessionFactValue = {
    windowMonths: POLICY.concession.windowMonths,
    discountsInWindow,
    pausesInWindow,
    downgradesInWindow,
    concessionsOnInvoice,
  };
  const e7: PlansFactValue = {
    currentPlanId: currentPlan?.id ?? null,
    currentPlanName: currentPlan?.name ?? null,
    currentPlanPricePaise: currentPlan?.price_paise ?? null,
    cheaperPlans,
  };
  const e8: RiskFactValue = {
    fraudIndicator: fraudCodes.length > 0,
    fraudCodes,
    failureCode,
  };

  return [
    {
      id: 'E1',
      kind: 'customer',
      statement: `Customer ${customer.name} (${customer.id}), email ${customer.email}.`,
      value: e1,
    },
    {
      id: 'E2',
      kind: 'invoice',
      statement: `Invoice ${invoice.id} for the ${currentPlan?.name ?? invoice.plan_id} plan is ${invoice.amount_paise} paise (${invoice.currency}), status ${invoice.status}, due ${invoice.due_at}${invoice.paid_at ? `, paid ${invoice.paid_at}` : ''}.`,
      value: e2,
    },
    {
      id: 'E3',
      kind: 'latest_failed_payment',
      statement: latestFailure
        ? `Latest failed payment ${latestFailure.id} on invoice ${invoice.id} failed with code ${failureCode} at ${latestFailure.attempted_at} (${failedOnInvoice.length} failed attempt(s) on this invoice).`
        : `No failed payment attempt is recorded on invoice ${invoice.id}.`,
      value: e3,
    },
    {
      id: 'E4',
      kind: 'payment_history',
      statement: `Customer has ${customerSucceeded} succeeded and ${customerFailed} failed payment(s) on record; invoice ${invoice.id} has ${failedOnInvoice.length} failed attempt(s), ${priorRetries.length} counted retry action(s) (${retriesRemaining} remaining)${lastRetryAt ? `, last retry action at ${lastRetryAt}` : ''}.`,
      value: e4,
    },
    {
      id: 'E5',
      kind: 'outreach_history',
      statement: `${sortedOutreach.length} message(s) already sent to this customer${lastMessageAt ? `, last at ${lastMessageAt}` : ''}.`,
      value: e5,
    },
    {
      id: 'E6',
      kind: 'concession_history',
      statement: `In the last ${POLICY.concession.windowMonths} months: ${discountsInWindow} discount(s), ${pausesInWindow} pause(s), ${downgradesInWindow} downgrade(s); ${concessionsOnInvoice} concession(s) on invoice ${invoice.id}.`,
      value: e6,
    },
    {
      id: 'E7',
      kind: 'plans_catalog',
      statement: `Current plan ${currentPlan?.name ?? 'unknown'} at ${currentPlan?.price_paise ?? 'unknown'} paise; cheaper catalog plans: ${cheaperPlans.map((p) => `${p.name} (${p.pricePaise} paise)`).join(', ') || 'none'}.`,
      value: e7,
    },
    {
      id: 'E8',
      kind: 'risk_flags',
      statement: fraudCodes.length > 0
        ? `Risk flags present: failure code ${fraudCodes.join(', ')} is a fraud-class code; only a card update request and human review are permitted, and no customer text may mention theft or fraud.`
        : `No fraud-class failure code on invoice ${invoice.id}.`,
      value: e8,
    },
  ];
}

export function getFact<T = unknown>(facts: readonly DossierFact[], id: string): T | undefined {
  return facts.find((fact) => fact.id === id)?.value as T | undefined;
}
