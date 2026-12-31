import { randomUUID } from 'node:crypto';
import type { CustomersTable, Db, DossierFact, InvoicesTable } from '../db/schema.ts';
import { buildDossierFacts } from '../domain/dossier.ts';
import {
  getCustomer,
  getCustomerActions,
  getDiscountHistory,
  getInvoice,
  getOutreach,
  getPaymentHistory,
  getPlanChangeHistory,
  getPlans,
  type ReadFaults,
  type ReadToolOptions,
} from '../tools/read-tools.ts';
import { startTimer } from './tracing.ts';

/**
 * Research step: plain deterministic code, no model call. Reads customer,
 * invoice, payment history, outreach, discount/plan-change history and plans
 * through the read tools and stores an evidence dossier with stable ids
 * E1..E8. Any read failure propagates as a typed ToolError so the
 * orchestrator can hold the case instead of inventing facts.
 */

export interface ResearchInput {
  caseId: string;
  customerId: string;
  invoiceId: string;
  now: string;
  faults?: ReadFaults;
}

export interface ResearchOutput {
  dossierId: string;
  facts: DossierFact[];
  customer: CustomersTable;
  invoice: InvoicesTable;
  durationMs: number;
}

export async function runResearch(db: Db, input: ResearchInput): Promise<ResearchOutput> {
  const options: ReadToolOptions = { faults: input.faults };
  const timer = startTimer();

  const customer = await getCustomer(db, { customerId: input.customerId }, options);
  const invoice = await getInvoice(db, { id: input.invoiceId }, options);
  const paymentHistory = await getPaymentHistory(db, { customerId: input.customerId }, options);
  const plans = await getPlans(db, {}, options);
  const outreach = await getOutreach(db, { customerId: input.customerId }, options);
  await getDiscountHistory(db, { customerId: input.customerId }, options);
  await getPlanChangeHistory(db, { customerId: input.customerId }, options);
  const customerActions = await getCustomerActions(db, { customerId: input.customerId });

  const facts = buildDossierFacts({
    customer,
    invoice,
    plans: plans.plans,
    customerPayments: paymentHistory.payments,
    outreach: outreach.messages,
    customerActions,
    now: input.now,
  });

  const dossierId = `dos_${randomUUID()}`;
  await db
    .insertInto('dossiers')
    .values({
      id: dossierId,
      case_id: input.caseId,
      facts,
      created_at: input.now,
    })
    .execute();

  return { dossierId, facts, customer, invoice, durationMs: timer() };
}
