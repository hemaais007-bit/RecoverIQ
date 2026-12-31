import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db, ProposedActionsTable } from '../db/schema.ts';
import {
  ACTION_SOURCES,
  type ActionSource,
  type ActionType,
} from '../domain/types.ts';
import type { ActionTerms } from '../domain/policy/terms.ts';
import {
  HumanReviewTermsSchema,
  NoActionTermsSchema,
  OfferDiscountTermsSchema,
  OfferDowngradeTermsSchema,
  OfferPauseTermsSchema,
  RetryPaymentTermsSchema,
  SendMessageTermsSchema,
  hashActionTerms,
  makeIdempotencyKey,
} from '../domain/policy/terms.ts';
import { ToolError, parseInput } from './errors.ts';

/**
 * Stripe-shaped write tools. They never execute a financial action: each one
 * only *prepares* a PENDING proposed action for the policy kernel and verifier
 * to judge. Execution happens later through safe commit + dispatcher.
 *
 * The customer/invoice always come from the case row (never from the caller),
 * so a proposed action can never be attached to a different customer/invoice.
 */

const CommonSchema = z.object({
  caseId: z.string().trim().min(1).max(80),
  round: z.number().int().min(1).max(3),
  reason: z.string().trim().min(1).max(1200),
  evidenceIds: z.array(z.string().trim().min(1).max(32)).min(1).max(12),
  source: z.enum(ACTION_SOURCES),
  actionId: z.string().trim().min(3).max(80).optional(),
  now: z.iso.datetime(),
});

const RetryInputSchema = CommonSchema.extend({ terms: RetryPaymentTermsSchema }).strict();
const MessageInputSchema = CommonSchema.extend({ terms: SendMessageTermsSchema }).strict();
const DiscountInputSchema = CommonSchema.extend({ terms: OfferDiscountTermsSchema }).strict();
const PauseInputSchema = CommonSchema.extend({ terms: OfferPauseTermsSchema }).strict();
const DowngradeInputSchema = CommonSchema.extend({ terms: OfferDowngradeTermsSchema }).strict();
const ReviewInputSchema = CommonSchema.extend({ terms: HumanReviewTermsSchema }).strict();
const NoActionInputSchema = CommonSchema.extend({ terms: NoActionTermsSchema }).strict();

type CommonInput = z.infer<typeof CommonSchema>;

export interface PrepareRetryInput extends CommonInput {
  terms: { type: 'retry_payment'; retryAt: string };
}
export interface PrepareMessageInput extends CommonInput {
  terms: { type: 'send_message'; messageType: string };
}
export interface PrepareDiscountInput extends CommonInput {
  terms: { type: 'offer_discount'; percent: number };
}
export interface PreparePauseInput extends CommonInput {
  terms: { type: 'offer_pause'; pauseDays: number };
}
export interface PrepareDowngradeInput extends CommonInput {
  terms: { type: 'offer_downgrade'; toPlanId: string };
}
export interface PrepareReviewInput extends CommonInput {
  terms: { type: 'human_review' };
}
export interface PrepareNoActionInput extends CommonInput {
  terms: { type: 'no_action' };
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; message?: unknown };
  if (candidate.code === '23505') return true;
  return typeof candidate.message === 'string' && /duplicate key|unique constraint/i.test(candidate.message);
}

async function insertPendingAction(
  db: Db,
  common: CommonInput,
  type: ActionType,
  terms: ActionTerms,
): Promise<ProposedActionsTable> {
  const caseRow = await db
    .selectFrom('cases')
    .selectAll()
    .where('id', '=', common.caseId)
    .executeTakeFirst();
  if (!caseRow) throw new ToolError('NOT_FOUND', `Case ${common.caseId} was not found`);
  if (caseRow.status !== 'open') {
    throw new ToolError(
      'CONFLICT',
      `Case ${common.caseId} is ${caseRow.status} and does not accept new proposals`,
    );
  }

  const actionId = common.actionId ?? `act_${randomUUID()}`;
  const row: ProposedActionsTable = {
    id: actionId,
    case_id: caseRow.id,
    customer_id: caseRow.customer_id,
    invoice_id: caseRow.invoice_id,
    round: common.round,
    type,
    status: 'pending',
    terms,
    reason: common.reason,
    evidence_ids: common.evidenceIds,
    idempotency_key: makeIdempotencyKey(actionId),
    source: common.source as ActionSource,
    verifier_verdict: null,
    verifier_reason: null,
    created_at: common.now,
    updated_at: common.now,
  };

  try {
    await db.insertInto('proposed_actions').values(row).execute();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ToolError(
        'CONFLICT',
        `Action id or idempotency key already exists (${actionId})`,
        { termsHash: hashActionTerms(terms) },
      );
    }
    throw error;
  }
  return row;
}

export async function prepareRetry(db: Db, input: PrepareRetryInput): Promise<ProposedActionsTable> {
  const parsed = parseInput(RetryInputSchema, input, 'prepareRetry');
  return insertPendingAction(db, parsed, 'retry_payment', parsed.terms);
}

export async function prepareMessage(
  db: Db,
  input: PrepareMessageInput,
): Promise<ProposedActionsTable> {
  const parsed = parseInput(MessageInputSchema, input, 'prepareMessage');
  return insertPendingAction(db, parsed, 'send_message', parsed.terms);
}

export async function prepareDiscount(
  db: Db,
  input: PrepareDiscountInput,
): Promise<ProposedActionsTable> {
  const parsed = parseInput(DiscountInputSchema, input, 'prepareDiscount');
  return insertPendingAction(db, parsed, 'offer_discount', parsed.terms);
}

export async function preparePause(
  db: Db,
  input: PreparePauseInput,
): Promise<ProposedActionsTable> {
  const parsed = parseInput(PauseInputSchema, input, 'preparePause');
  return insertPendingAction(db, parsed, 'offer_pause', parsed.terms);
}

export async function prepareDowngrade(
  db: Db,
  input: PrepareDowngradeInput,
): Promise<ProposedActionsTable> {
  const parsed = parseInput(DowngradeInputSchema, input, 'prepareDowngrade');
  return insertPendingAction(db, parsed, 'offer_downgrade', parsed.terms);
}

export async function prepareReviewTask(
  db: Db,
  input: PrepareReviewInput,
): Promise<ProposedActionsTable> {
  const parsed = parseInput(ReviewInputSchema, input, 'prepareReviewTask');
  return insertPendingAction(db, parsed, 'human_review', parsed.terms);
}

export async function prepareNoAction(
  db: Db,
  input: PrepareNoActionInput,
): Promise<ProposedActionsTable> {
  const parsed = parseInput(NoActionInputSchema, input, 'prepareNoAction');
  return insertPendingAction(db, parsed, 'no_action', parsed.terms);
}
