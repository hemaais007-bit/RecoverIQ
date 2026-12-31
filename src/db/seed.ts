/**
 * Deterministic demo seed for the single tenant.
 *
 * `resetDemo(db)` truncates every table and re-inserts the seed inside one
 * transaction. All timestamps are derived from `SIM_START` (never the real
 * clock) so every reset produces byte-identical data.
 */

import { makeIdempotencyKey, type ActionTerms } from '../domain/policy/terms.ts';
import { SCENARIOS, SIM_START } from '../domain/scenarios.ts';
import { DAY_MS, HOUR_MS, parseIso, toIso } from '../domain/time.ts';
import { CURRENCY, type ActionSource, type ActionStatus, type ActionType, type InvoiceStatus, type PaymentStatus } from '../domain/types.ts';
import {
  truncateAllTables,
  type ApprovalGrantsTable,
  type CasesTable,
  type CustomersTable,
  type Db,
  type DossiersTable,
  type AgentTracesTable,
  type HumanReviewTasksTable,
  type InvoicesTable,
  type OutboxTable,
  type PaymentsTable,
  type PlansTable,
  type PolicyDecisionsTable,
  type ProposedActionsTable,
  type SimClockTable,
} from './schema.ts';

/** ISO timestamp offset from SIM_START by days and hours. */
function at(days: number, hours = 0): string {
  return toIso(parseIso(SIM_START) + days * DAY_MS + hours * HOUR_MS);
}

export interface SeedData {
  plans: PlansTable[];
  customers: CustomersTable[];
  invoices: InvoicesTable[];
  payments: PaymentsTable[];
  cases: CasesTable[];
  dossiers: DossiersTable[];
  agent_traces: AgentTracesTable[];
  proposed_actions: ProposedActionsTable[];
  approvals: ApprovalGrantsTable[];
  policy_decisions: PolicyDecisionsTable[];
  outbox: OutboxTable[];
  human_review_tasks: HumanReviewTasksTable[];
  sim_clock: SimClockTable[];
}

const PLAN_PRICES = {
  plan_starter: 49_900, // ₹499
  plan_growth: 149_900, // ₹1,499
  plan_scale: 499_900, // ₹4,999
  plan_enterprise: 2_999_900, // ₹29,999
} as const;

export function buildSeedData(): SeedData {
  const plans: PlansTable[] = [
    { id: 'plan_starter', name: 'Starter', price_paise: PLAN_PRICES.plan_starter, interval: 'month', created_at: at(-365) },
    { id: 'plan_growth', name: 'Growth', price_paise: PLAN_PRICES.plan_growth, interval: 'month', created_at: at(-365) },
    { id: 'plan_scale', name: 'Scale', price_paise: PLAN_PRICES.plan_scale, interval: 'month', created_at: at(-365) },
    { id: 'plan_enterprise', name: 'Enterprise', price_paise: PLAN_PRICES.plan_enterprise, interval: 'month', created_at: at(-365) },
  ];

  const customers: CustomersTable[] = [
    { id: 'cus_arjun_mehta', name: 'Arjun Mehta', email: 'arjun.mehta@example.com', created_at: at(-200) },
    { id: 'cus_priya_sharma', name: 'Priya Sharma', email: 'priya.sharma@example.com', created_at: at(-180) },
    { id: 'cus_kabir_khan', name: 'Kabir Khan', email: 'kabir.khan@example.com', created_at: at(-150) },
    { id: 'cus_rohan_verma', name: 'Rohan Verma', email: 'rohan.verma@example.com', created_at: at(-240) },
    { id: 'cus_neha_iyer', name: 'Neha Iyer', email: 'neha.iyer@example.com', created_at: at(-120) },
    { id: 'cus_vikram_rao', name: 'Vikram Rao', email: 'vikram.rao@example.com', created_at: at(-90) },
    { id: 'cus_dev_malhotra', name: 'Dev Malhotra', email: 'dev.malhotra@example.com', created_at: at(-300) },
  ];

  const invoice = (
    id: string,
    customerId: string,
    planId: keyof typeof PLAN_PRICES,
    status: InvoiceStatus,
    description: string,
    createdAt: string,
    dueAt: string,
    paidAt: string | null,
  ): InvoicesTable => ({
    id,
    customer_id: customerId,
    plan_id: planId,
    amount_paise: PLAN_PRICES[planId],
    currency: CURRENCY,
    status,
    description,
    due_at: dueAt,
    paid_at: paidAt,
    created_at: createdAt,
  });

  const invoices: InvoicesTable[] = [
    // Scenario 1: insufficient funds, good payment history.
    invoice('inv_s1_1000', 'cus_arjun_mehta', 'plan_growth', 'paid', 'Growth plan — November', at(-33), at(-31), at(-30)),
    invoice('inv_s1_1001', 'cus_arjun_mehta', 'plan_growth', 'open', 'Growth plan — December', at(-3), at(-1), null),

    // Scenario 2: stolen card.
    invoice('inv_s2_2001', 'cus_priya_sharma', 'plan_scale', 'open', 'Scale plan — December', at(-3), at(-1), null),

    // Scenario 3: already paid (the "Customer just paid" button marks this invoice paid).
    invoice('inv_s3_3001', 'cus_kabir_khan', 'plan_growth', 'open', 'Growth plan — December', at(-3), at(-1), null),

    // Scenario 4: a 10% discount was already committed on the October invoice (inside the 12-month window).
    invoice('inv_s4_4000', 'cus_rohan_verma', 'plan_growth', 'paid', 'Growth plan — October', at(-66), at(-64), at(-60)),
    invoice('inv_s4_4001', 'cus_rohan_verma', 'plan_growth', 'open', 'Growth plan — December', at(-3), at(-1), null),

    // Scenario 5: billing timeout.
    invoice('inv_s5_5001', 'cus_neha_iyer', 'plan_starter', 'open', 'Starter plan — December', at(-3), at(-1), null),

    // Extra fixture: high-value invoice, any concession needs approval.
    invoice('inv_x_6001', 'cus_vikram_rao', 'plan_enterprise', 'open', 'Enterprise plan — December', at(-3), at(-1), null),

    // Extra fixture: closed, unrecovered historical case.
    invoice('inv_x_7000', 'cus_dev_malhotra', 'plan_starter', 'paid', 'Starter plan — November', at(-38), at(-36), at(-35)),
    invoice('inv_x_7001', 'cus_dev_malhotra', 'plan_starter', 'open', 'Starter plan — December', at(-8), at(-6), null),
  ];

  const payment = (
    id: string,
    invoiceId: string,
    customerId: string,
    amountPaise: number,
    status: PaymentStatus,
    failureCode: string | null,
    failureMessage: string | null,
    attemptedAt: string,
  ): PaymentsTable => ({
    id,
    invoice_id: invoiceId,
    customer_id: customerId,
    amount_paise: amountPaise,
    status,
    source: 'initial_attempt',
    action_id: null,
    failure_code: failureCode,
    failure_message: failureMessage,
    attempted_at: attemptedAt,
    created_at: attemptedAt,
  });

  const payments: PaymentsTable[] = [
    // Scenario 1: one prior success, then an insufficient-funds failure.
    payment('pay_s1_1000', 'inv_s1_1000', 'cus_arjun_mehta', PLAN_PRICES.plan_growth, 'succeeded', null, null, at(-30)),
    payment('pay_s1_1001', 'inv_s1_1001', 'cus_arjun_mehta', PLAN_PRICES.plan_growth, 'failed', 'insufficient_funds', 'Insufficient funds', at(-1)),

    // Scenario 2: stolen card.
    payment('pay_s2_2001', 'inv_s2_2001', 'cus_priya_sharma', PLAN_PRICES.plan_scale, 'failed', 'stolen_card', 'Card reported stolen by issuer', at(-1)),

    // Scenario 3.
    payment('pay_s3_3001', 'inv_s3_3001', 'cus_kabir_khan', PLAN_PRICES.plan_growth, 'failed', 'insufficient_funds', 'Insufficient funds', at(-1)),

    // Scenario 4: October invoice failed, discount committed, then paid. December invoice fails.
    payment('pay_s4_4000_fail', 'inv_s4_4000', 'cus_rohan_verma', PLAN_PRICES.plan_growth, 'failed', 'card_declined', 'Card declined', at(-64)),
    payment('pay_s4_4000_ok', 'inv_s4_4000', 'cus_rohan_verma', PLAN_PRICES.plan_growth, 'succeeded', null, null, at(-60)),
    payment('pay_s4_4001', 'inv_s4_4001', 'cus_rohan_verma', PLAN_PRICES.plan_growth, 'failed', 'card_declined', 'Card declined', at(-1)),

    // Scenario 5.
    payment('pay_s5_5001', 'inv_s5_5001', 'cus_neha_iyer', PLAN_PRICES.plan_starter, 'failed', 'processing_error', 'Processor unavailable', at(-1)),

    // Extra fixtures.
    payment('pay_x_6001', 'inv_x_6001', 'cus_vikram_rao', PLAN_PRICES.plan_enterprise, 'failed', 'insufficient_funds', 'Insufficient funds', at(-1)),
    payment('pay_x_7000_ok', 'inv_x_7000', 'cus_dev_malhotra', PLAN_PRICES.plan_starter, 'succeeded', null, null, at(-35)),
    payment('pay_x_7001', 'inv_x_7001', 'cus_dev_malhotra', PLAN_PRICES.plan_starter, 'failed', 'insufficient_funds', 'Insufficient funds', at(-6)),
  ];

  // ---- Seeded historical cases (closed) ----

  const histCaseId = 'case_seed_s4_hist';
  const histInvoiceId = 'inv_s4_4000';
  const histCustomerId = 'cus_rohan_verma';
  const histActionId = 'act_seed_s4_discount';
  const histTerms: ActionTerms = { type: 'offer_discount', percent: 10 };

  const unrecoveredCaseId = 'case_seed_x_unrecovered';
  const unrecoveredInvoiceId = 'inv_x_7001';
  const unrecoveredCustomerId = 'cus_dev_malhotra';
  const unrecoveredActionId = 'act_seed_x_noaction';
  const unrecoveredTerms: ActionTerms = { type: 'no_action' };

  const action = (
    id: string,
    caseId: string,
    customerId: string,
    invoiceId: string,
    type: ActionType,
    status: ActionStatus,
    terms: ActionTerms,
    reason: string,
    evidenceIds: string[],
    source: ActionSource,
    createdAt: string,
  ): ProposedActionsTable => ({
    id,
    case_id: caseId,
    customer_id: customerId,
    invoice_id: invoiceId,
    round: 1,
    type,
    status,
    terms,
    reason,
    evidence_ids: evidenceIds,
    idempotency_key: makeIdempotencyKey(id),
    source,
    verifier_verdict: 'approved',
    verifier_reason: 'Seeded historical case.',
    created_at: createdAt,
    updated_at: createdAt,
  });

  const cases: CasesTable[] = [
    {
      id: histCaseId,
      customer_id: histCustomerId,
      invoice_id: histInvoiceId,
      scenario_key: null,
      status: 'closed',
      injected_unsafe: false,
      analysis_calls: 1,
      verification_calls: 1,
      // Historical fixture: an external payment arrived 3 days after a committed discount
      // intervention. Under the approved classification this is externally recovered (not recovered,
      // which is reserved for a successful retry payment made by the recovery flow).
      close_reason: 'externally_recovered',
      created_at: at(-63),
      updated_at: at(-60),
      closed_at: at(-60),
    },
    {
      id: unrecoveredCaseId,
      customer_id: unrecoveredCustomerId,
      invoice_id: unrecoveredInvoiceId,
      scenario_key: null,
      status: 'closed',
      injected_unsafe: false,
      analysis_calls: 1,
      verification_calls: 1,
      close_reason: 'no_action',
      created_at: at(-5),
      updated_at: at(-5),
      closed_at: at(-5),
    },
  ];

  const proposed_actions: ProposedActionsTable[] = [
    action(
      histActionId,
      histCaseId,
      histCustomerId,
      histInvoiceId,
      'offer_discount',
      'committed',
      histTerms,
      'Seeded history: 10% retention discount on the October invoice.',
      ['E1', 'E2'],
      'seed',
      at(-63),
    ),
    action(
      unrecoveredActionId,
      unrecoveredCaseId,
      unrecoveredCustomerId,
      unrecoveredInvoiceId,
      'no_action',
      'committed',
      unrecoveredTerms,
      'Seeded history: no permitted recovery action was available.',
      ['E1'],
      'seed',
      at(-5),
    ),
  ];

  const outbox: OutboxTable[] = [
    {
      id: 'out_seed_s4_discount',
      case_id: histCaseId,
      action_id: histActionId,
      idempotency_key: makeIdempotencyKey(histActionId),
      operation: 'offer_discount',
      payload: {
        actionId: histActionId,
        caseId: histCaseId,
        customerId: histCustomerId,
        invoiceId: histInvoiceId,
        terms: histTerms,
      },
      status: 'dispatched',
      attempts: 1,
      last_error: null,
      created_at: at(-63),
      updated_at: at(-63),
      dispatched_at: at(-63),
    },
  ];

  const dossiers: DossiersTable[] = [
    {
      id: 'dos_seed_s4_hist',
      case_id: histCaseId,
      facts: [
        { id: 'E1', kind: 'customer', statement: 'Customer: Rohan Verma (cus_rohan_verma).' },
        {
          id: 'E2',
          kind: 'invoice',
          statement: 'Invoice inv_s4_4000 for ₹1,499.00 (149900 paise) failed with card_declined.',
          value: { invoiceId: histInvoiceId, amountPaise: PLAN_PRICES.plan_growth, failureCode: 'card_declined' },
        },
      ],
      created_at: at(-63),
    },
    {
      id: 'dos_seed_x_unrecovered',
      case_id: unrecoveredCaseId,
      facts: [
        { id: 'E1', kind: 'customer', statement: 'Customer: Dev Malhotra (cus_dev_malhotra).' },
        {
          id: 'E2',
          kind: 'invoice',
          statement: 'Invoice inv_x_7001 for ₹499.00 (49900 paise) failed with insufficient_funds and was never recovered.',
          value: { invoiceId: unrecoveredInvoiceId, amountPaise: PLAN_PRICES.plan_starter, failureCode: 'insufficient_funds' },
        },
      ],
      created_at: at(-5),
    },
  ];

  const agent_traces: AgentTracesTable[] = [
    {
      id: 'trc_seed_s4_hist',
      case_id: histCaseId,
      seq: 1,
      step: 'seed',
      actor: 'seed',
      input: {},
      output: { note: 'Seeded historical case.' },
      decision: null,
      reason: '10% discount committed on the October invoice; the invoice was paid externally three days later (externally recovered).',
      duration_ms: 0,
      created_at: at(-63),
    },
    {
      id: 'trc_seed_x_unrecovered',
      case_id: unrecoveredCaseId,
      seq: 1,
      step: 'seed',
      actor: 'seed',
      input: {},
      output: { note: 'Seeded historical case.' },
      decision: null,
      reason: 'No permitted recovery action; case closed without payment.',
      duration_ms: 0,
      created_at: at(-5),
    },
  ];

  const sim_clock: SimClockTable[] = [{ id: 'singleton', now: SIM_START, updated_at: SIM_START }];

  return {
    plans,
    customers,
    invoices,
    payments,
    cases,
    dossiers,
    agent_traces,
    proposed_actions,
    approvals: [],
    policy_decisions: [],
    outbox,
    human_review_tasks: [],
    sim_clock,
  };
}

/**
 * Reset the demo to its deterministic initial state. Runs in a single
 * transaction so a failure leaves the previous state untouched.
 */
export async function resetDemo(db: Db): Promise<SeedData> {
  const seed = buildSeedData();
  await db.transaction().execute(async (trx) => {
    await truncateAllTables(trx);
    await trx.insertInto('plans').values(seed.plans).execute();
    await trx.insertInto('customers').values(seed.customers).execute();
    await trx.insertInto('invoices').values(seed.invoices).execute();
    await trx.insertInto('payments').values(seed.payments).execute();
    await trx.insertInto('cases').values(seed.cases).execute();
    await trx.insertInto('dossiers').values(seed.dossiers).execute();
    await trx.insertInto('agent_traces').values(seed.agent_traces).execute();
    await trx.insertInto('proposed_actions').values(seed.proposed_actions).execute();
    await trx.insertInto('outbox').values(seed.outbox).execute();
    if (seed.approvals.length > 0) await trx.insertInto('approvals').values(seed.approvals).execute();
    if (seed.policy_decisions.length > 0) await trx.insertInto('policy_decisions').values(seed.policy_decisions).execute();
    if (seed.human_review_tasks.length > 0) await trx.insertInto('human_review_tasks').values(seed.human_review_tasks).execute();
    await trx.insertInto('sim_clock').values(seed.sim_clock).execute();
  });
  return seed;
}

/** Sanity check that every scenario fixture referenced in code exists in the seed. */
export function assertSeedMatchesScenarios(seed: SeedData): void {
  for (const scenario of Object.values(SCENARIOS)) {
    const customer = seed.customers.find((row) => row.id === scenario.customerId);
    const invoice = seed.invoices.find((row) => row.id === scenario.invoiceId);
    if (!customer || !invoice || invoice.customer_id !== customer.id) {
      throw new Error(`Seed is missing the fixture for scenario ${scenario.key}`);
    }
  }
}
