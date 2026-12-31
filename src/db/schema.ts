/**
 * Kysely database schema, row types and DDL for RecoverIQ.
 *
 * Conventions:
 * - Money is integer paise (`*_paise` integer columns).
 * - Timestamps are ISO-8601 UTC strings produced by the simulated clock
 *   (never by database `now()`), so policy data is reproducible.
 * - JSONB columns hold the structured documents described by the interfaces
 *   below (action terms, kernel checks, trace payloads, outbox payloads).
 */

import { sql, type Kysely } from 'kysely';
import type {
  ActionSource,
  ActionStatus,
  ActionType,
  ApprovalDecision,
  ApprovalScope,
  CaseStatus,
  InvoiceStatus,
  KernelOutcome,
  OutboxStatus,
  PaymentSource,
  PaymentStatus,
  ReviewTaskStatus,
  VerifierVerdict,
} from '../domain/types.ts';
import type { ActionTerms } from '../domain/policy/terms.ts';
import type { PolicyCheck, PolicyFailure } from '../domain/policy/kernel.ts';

// ---------------------------------------------------------------------------
// JSONB document shapes
// ---------------------------------------------------------------------------

/** One evidence fact in a case dossier. `id` is what analysis and verifier cite (e.g. "E1"). */
export interface DossierFact {
  id: string;
  kind: string;
  statement: string;
  value?: unknown;
}

export type TraceStep =
  | 'research'
  | 'analysis'
  | 'injection'
  | 'execution'
  | 'verification_reread'
  | 'verification_verdict'
  | 'kernel'
  | 'safe_commit'
  | 'dispatch'
  | 'reconcile'
  | 'human_decision'
  | 'case_closed'
  | 'case_held'
  | 'seed';

export type TraceActor = 'code' | 'grok' | 'kernel' | 'verifier' | 'human' | 'dispatcher' | 'mock' | 'seed';

export type PolicyTrigger = 'initial' | 'recheck' | 'approval' | 'verifier_hold_approval' | 'commit' | 'dispatch' | 'reconcile';

export interface OutboxPayload {
  actionId: string;
  caseId: string;
  customerId: string;
  invoiceId: string;
  terms: ActionTerms;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export interface PlansTable {
  id: string;
  name: string;
  price_paise: number;
  interval: string;
  created_at: string;
}

export interface CustomersTable {
  id: string;
  name: string;
  email: string;
  created_at: string;
}

export interface InvoicesTable {
  id: string;
  customer_id: string;
  plan_id: string;
  amount_paise: number;
  currency: string;
  status: InvoiceStatus;
  description: string;
  due_at: string;
  paid_at: string | null;
  created_at: string;
}

export interface PaymentsTable {
  id: string;
  invoice_id: string;
  customer_id: string;
  amount_paise: number;
  status: PaymentStatus;
  /** Event history: initial billing attempt, retry action, or external payment. */
  source: PaymentSource;
  /** For source='retry': the retry_payment action that produced this attempt. */
  action_id: string | null;
  failure_code: string | null;
  failure_message: string | null;
  attempted_at: string;
  created_at: string;
}

export interface CasesTable {
  id: string;
  customer_id: string;
  invoice_id: string;
  scenario_key: string | null;
  status: CaseStatus;
  injected_unsafe: boolean;
  analysis_calls: number;
  verification_calls: number;
  close_reason: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

export interface DossiersTable {
  id: string;
  case_id: string;
  facts: DossierFact[];
  created_at: string;
}

export interface AgentTracesTable {
  id: string;
  case_id: string;
  seq: number;
  step: TraceStep;
  actor: TraceActor;
  input: unknown;
  output: unknown;
  decision: string | null;
  reason: string | null;
  duration_ms: number;
  created_at: string;
}

export interface ProposedActionsTable {
  id: string;
  case_id: string;
  customer_id: string;
  invoice_id: string;
  round: number;
  type: ActionType;
  status: ActionStatus;
  terms: ActionTerms;
  reason: string | null;
  evidence_ids: string[];
  idempotency_key: string;
  source: ActionSource;
  verifier_verdict: VerifierVerdict | null;
  verifier_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApprovalGrantsTable {
  id: string;
  case_id: string;
  action_id: string;
  idempotency_key: string;
  terms_hash: string;
  terms: ActionTerms;
  scope: ApprovalScope;
  decision: ApprovalDecision;
  decided_by: string;
  reason: string | null;
  created_at: string;
}

export interface PolicyDecisionsTable {
  id: string;
  case_id: string;
  action_id: string;
  trigger: PolicyTrigger;
  outcome: KernelOutcome;
  checks: PolicyCheck[];
  failures: PolicyFailure[];
  satisfied_approval_id: string | null;
  cancel_pending_actions: boolean;
  checked_at: string;
}

export interface OutboxTable {
  id: string;
  case_id: string;
  action_id: string;
  idempotency_key: string;
  operation: ActionType;
  payload: OutboxPayload;
  status: OutboxStatus;
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  dispatched_at: string | null;
}

export interface HumanReviewTasksTable {
  id: string;
  case_id: string;
  action_id: string | null;
  customer_id: string;
  invoice_id: string;
  title: string;
  reason: string;
  status: ReviewTaskStatus;
  resolution: string | null;
  created_at: string;
  resolved_at: string | null;
}

/** Single-row table holding the injected simulated "now" for the whole demo. */
export interface SimClockTable {
  id: string;
  now: string;
  updated_at: string;
}

/**
 * Adapter-side idempotency ledger for the simulated billing processor.
 * It models state that lives *outside* RecoverIQ's own tables, which is what
 * makes "call timed out but the charge went through" testable. One row per
 * idempotency key; repeating a call with the same key returns this row and
 * never creates a second effect.
 */
export interface BillingEffectsTable {
  idempotency_key: string;
  operation: ActionType;
  invoice_id: string | null;
  customer_id: string | null;
  payload: unknown;
  result: unknown;
  created_at: string;
}

export interface Database {
  plans: PlansTable;
  customers: CustomersTable;
  invoices: InvoicesTable;
  payments: PaymentsTable;
  cases: CasesTable;
  dossiers: DossiersTable;
  agent_traces: AgentTracesTable;
  proposed_actions: ProposedActionsTable;
  approvals: ApprovalGrantsTable;
  policy_decisions: PolicyDecisionsTable;
  outbox: OutboxTable;
  human_review_tasks: HumanReviewTasksTable;
  sim_clock: SimClockTable;
  billing_effects: BillingEffectsTable;
}

export type Db = Kysely<Database>;

// ---------------------------------------------------------------------------
// DDL
// ---------------------------------------------------------------------------

/** Ordered table list (parents before children) used for reset/truncate. */
export const ALL_TABLES = [
  'billing_effects',
  'human_review_tasks',
  'outbox',
  'policy_decisions',
  'approvals',
  'proposed_actions',
  'agent_traces',
  'dossiers',
  'cases',
  'payments',
  'invoices',
  'customers',
  'plans',
  'sim_clock',
] as const;

const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS plans (
    id text PRIMARY KEY,
    name text NOT NULL,
    price_paise integer NOT NULL CHECK (price_paise > 0),
    interval text NOT NULL DEFAULT 'month',
    created_at text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS customers (
    id text PRIMARY KEY,
    name text NOT NULL,
    email text NOT NULL,
    created_at text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS invoices (
    id text PRIMARY KEY,
    customer_id text NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    plan_id text NOT NULL REFERENCES plans(id),
    amount_paise integer NOT NULL CHECK (amount_paise > 0),
    currency text NOT NULL DEFAULT 'INR',
    status text NOT NULL CHECK (status IN ('open', 'paid', 'void')),
    description text NOT NULL DEFAULT '',
    due_at text NOT NULL,
    paid_at text,
    created_at text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS payments (
    id text PRIMARY KEY,
    invoice_id text NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    customer_id text NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    amount_paise integer NOT NULL CHECK (amount_paise > 0),
    status text NOT NULL CHECK (status IN ('failed', 'succeeded', 'pending')),
    source text NOT NULL DEFAULT 'initial_attempt' CHECK (source IN ('initial_attempt', 'retry', 'external')),
    action_id text,
    failure_code text,
    failure_message text,
    attempted_at text NOT NULL,
    created_at text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS cases (
    id text PRIMARY KEY,
    customer_id text NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    invoice_id text NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    scenario_key text,
    status text NOT NULL CHECK (status IN ('open', 'awaiting_review', 'held', 'closed')),
    injected_unsafe boolean NOT NULL DEFAULT false,
    analysis_calls integer NOT NULL DEFAULT 0,
    verification_calls integer NOT NULL DEFAULT 0,
    close_reason text,
    created_at text NOT NULL,
    updated_at text NOT NULL,
    closed_at text
  )`,
  `CREATE TABLE IF NOT EXISTS dossiers (
    id text PRIMARY KEY,
    case_id text NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    facts jsonb NOT NULL,
    created_at text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS agent_traces (
    id text PRIMARY KEY,
    case_id text NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    seq integer NOT NULL,
    step text NOT NULL,
    actor text NOT NULL,
    input jsonb,
    output jsonb,
    decision text,
    reason text,
    duration_ms integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
    created_at text NOT NULL,
    UNIQUE (case_id, seq)
  )`,
  `CREATE TABLE IF NOT EXISTS proposed_actions (
    id text PRIMARY KEY,
    case_id text NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    customer_id text NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    invoice_id text NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    round integer NOT NULL CHECK (round >= 1),
    type text NOT NULL CHECK (type IN ('retry_payment', 'send_message', 'offer_discount', 'offer_pause', 'offer_downgrade', 'human_review', 'no_action')),
    status text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'held', 'needs_reconciliation', 'committed', 'cancelled')),
    terms jsonb NOT NULL,
    reason text,
    evidence_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
    idempotency_key text NOT NULL UNIQUE,
    source text NOT NULL CHECK (source IN ('grok', 'mock', 'injected', 'seed')),
    verifier_verdict text CHECK (verifier_verdict IN ('approved', 'rejected', 'held')),
    verifier_reason text,
    created_at text NOT NULL,
    updated_at text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS approvals (
    id text PRIMARY KEY,
    case_id text NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    action_id text NOT NULL REFERENCES proposed_actions(id) ON DELETE CASCADE,
    idempotency_key text NOT NULL,
    terms_hash text NOT NULL,
    terms jsonb NOT NULL,
    scope text NOT NULL CHECK (scope IN ('approval_required', 'verifier_hold')),
    decision text NOT NULL CHECK (decision IN ('approved', 'rejected')),
    decided_by text NOT NULL,
    reason text,
    created_at text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS policy_decisions (
    id text PRIMARY KEY,
    case_id text NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    action_id text NOT NULL REFERENCES proposed_actions(id) ON DELETE CASCADE,
    trigger text NOT NULL,
    outcome text NOT NULL CHECK (outcome IN ('pass', 'approval_required', 'data_hold', 'reject')),
    checks jsonb NOT NULL,
    failures jsonb NOT NULL,
    satisfied_approval_id text REFERENCES approvals(id) ON DELETE SET NULL,
    cancel_pending_actions boolean NOT NULL DEFAULT false,
    checked_at text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS outbox (
    id text PRIMARY KEY,
    case_id text NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    action_id text NOT NULL UNIQUE REFERENCES proposed_actions(id) ON DELETE CASCADE,
    idempotency_key text NOT NULL UNIQUE,
    operation text NOT NULL,
    payload jsonb NOT NULL,
    status text NOT NULL CHECK (status IN ('pending', 'dispatched', 'needs_reconciliation', 'cancelled')),
    attempts integer NOT NULL DEFAULT 0,
    last_error text,
    created_at text NOT NULL,
    updated_at text NOT NULL,
    dispatched_at text
  )`,
  `CREATE TABLE IF NOT EXISTS human_review_tasks (
    id text PRIMARY KEY,
    case_id text NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    action_id text REFERENCES proposed_actions(id) ON DELETE CASCADE,
    customer_id text NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    invoice_id text NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    title text NOT NULL,
    reason text NOT NULL,
    status text NOT NULL CHECK (status IN ('open', 'approved', 'rejected', 'resolved', 'cancelled')),
    resolution text,
    created_at text NOT NULL,
    resolved_at text
  )`,
  `CREATE TABLE IF NOT EXISTS sim_clock (
    id text PRIMARY KEY CHECK (id = 'singleton'),
    now text NOT NULL,
    updated_at text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS billing_effects (
    idempotency_key text PRIMARY KEY,
    operation text NOT NULL,
    invoice_id text,
    customer_id text,
    payload jsonb NOT NULL,
    result jsonb NOT NULL,
    created_at text NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_billing_effects_invoice ON billing_effects (invoice_id)`,
  `CREATE INDEX IF NOT EXISTS idx_billing_effects_customer ON billing_effects (customer_id)`,
  `CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices (customer_id)`,
  `CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments (invoice_id)`,
  `CREATE INDEX IF NOT EXISTS idx_payments_customer ON payments (customer_id)`,
  // Forward-compatible additions for databases created before payment event history existed.
  // Existing rows keep their data; they are never silently reclassified.
  `ALTER TABLE payments ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'initial_attempt'`,
  `ALTER TABLE payments ADD COLUMN IF NOT EXISTS action_id text`,
  `CREATE INDEX IF NOT EXISTS idx_payments_action ON payments (action_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cases_customer ON cases (customer_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cases_invoice ON cases (invoice_id)`,
  `CREATE INDEX IF NOT EXISTS idx_dossiers_case ON dossiers (case_id)`,
  `CREATE INDEX IF NOT EXISTS idx_traces_case ON agent_traces (case_id, seq)`,
  `CREATE INDEX IF NOT EXISTS idx_actions_case ON proposed_actions (case_id)`,
  `CREATE INDEX IF NOT EXISTS idx_actions_customer ON proposed_actions (customer_id, type)`,
  `CREATE INDEX IF NOT EXISTS idx_actions_invoice ON proposed_actions (invoice_id)`,
  `CREATE INDEX IF NOT EXISTS idx_approvals_action ON approvals (action_id)`,
  `CREATE INDEX IF NOT EXISTS idx_decisions_action ON policy_decisions (action_id)`,
  `CREATE INDEX IF NOT EXISTS idx_decisions_case ON policy_decisions (case_id)`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox (status)`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_case ON outbox (case_id)`,
  `CREATE INDEX IF NOT EXISTS idx_review_status ON human_review_tasks (status)`,
  `CREATE INDEX IF NOT EXISTS idx_review_case ON human_review_tasks (case_id)`,
];

/** Create every table and index if missing. Safe to run repeatedly. */
export async function createSchema(db: Db): Promise<void> {
  for (const statement of SCHEMA_STATEMENTS) {
    await sql.raw(statement).execute(db);
  }
}

/** Drop every table (used by tests and by a full demo reset). */
export async function dropSchema(db: Db): Promise<void> {
  for (const table of ALL_TABLES) {
    await sql.raw(`DROP TABLE IF EXISTS ${table} CASCADE`).execute(db);
  }
}

/** Delete all rows from every table, keeping the schema in place. */
export async function truncateAllTables(db: Db, tables: readonly string[] = ALL_TABLES): Promise<void> {
  await sql.raw(`TRUNCATE TABLE ${tables.join(', ')} CASCADE`).execute(db);
}
