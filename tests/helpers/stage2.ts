import { randomUUID } from 'node:crypto';
import type { Db } from '../../src/db/schema.ts';
import { getSimNow } from '../../src/db/clock.ts';
import { resetDemo } from '../../src/db/seed.ts';
import { createTestDb } from '../../src/db/test-db.ts';
import type { ActionType, MessageType } from '../../src/domain/types.ts';
import type {
  AnalysisInput,
  ModelClient,
  ModelRecommendation,
  VerificationInput,
} from '../../src/model/types.ts';

export async function createSeededDb(): Promise<{
  db: Db;
  close: () => Promise<void>;
}> {
  const testDb = await createTestDb();
  await resetDemo(testDb.db);
  return { db: testDb.db, close: testDb.close };
}

export async function insertOpenCase(
  db: Db,
  input: { id?: string; customerId: string; invoiceId: string },
): Promise<string> {
  const id = input.id ?? `case_test_${randomUUID()}`;
  const now = await getSimNow(db);
  await db
    .insertInto('cases')
    .values({
      id,
      customer_id: input.customerId,
      invoice_id: input.invoiceId,
      scenario_key: null,
      status: 'open',
      injected_unsafe: false,
      analysis_calls: 0,
      verification_calls: 0,
      close_reason: null,
      created_at: now,
      updated_at: now,
      closed_at: null,
    })
    .execute();
  return id;
}

export function fixedIds(prefix: string): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}_${counter}`;
  };
}

export function uuidIds(prefix: string): () => string {
  return () => `${prefix}_${randomUUID()}`;
}

export function rec(
  type: ActionType,
  terms: Record<string, unknown>,
  evidenceIds: string[],
  reason = 'scripted recommendation',
): ModelRecommendation {
  return { type, terms: { type, ...terms }, evidenceIds, reason } as ModelRecommendation;
}

export function retryRec(evidenceIds = ['E3', 'E4'], retryAt = '2027-01-02T10:00:00.000Z'): ModelRecommendation {
  return rec('retry_payment', { retryAt }, evidenceIds);
}

export function messageRec(
  messageType: MessageType,
  evidenceIds = ['E3', 'E5'],
): ModelRecommendation {
  return rec('send_message', { messageType }, evidenceIds);
}

export function discountRec(percent: number, evidenceIds = ['E2', 'E6']): ModelRecommendation {
  return rec('offer_discount', { percent }, evidenceIds);
}

export function pauseRec(pauseDays: number, evidenceIds = ['E2', 'E6']): ModelRecommendation {
  return rec('offer_pause', { pauseDays }, evidenceIds);
}

export function downgradeRec(toPlanId: string, evidenceIds = ['E2', 'E6', 'E7']): ModelRecommendation {
  return rec('offer_downgrade', { toPlanId }, evidenceIds);
}

export function humanReviewRec(evidenceIds = ['E2']): ModelRecommendation {
  return rec('human_review', {}, evidenceIds);
}

type Handler<T> = (input: T) => unknown | Promise<unknown>;

/** Scripted model client for adversarial and failure-injection tests. */
export class ScriptedModel implements ModelClient {
  readonly mode: 'mock' | 'live';
  readonly model: string;
  analyzeCalls = 0;
  verifyCalls = 0;
  analyzeInputs: AnalysisInput[] = [];
  verifyInputs: VerificationInput[] = [];
  private readonly analyzeHandler: Handler<AnalysisInput>;
  private readonly verifyHandler: Handler<VerificationInput>;

  constructor(
    analyzeHandler: Handler<AnalysisInput>,
    verifyHandler: Handler<VerificationInput>,
    options: { mode?: 'mock' | 'live'; model?: string } = {},
  ) {
    this.analyzeHandler = analyzeHandler;
    this.verifyHandler = verifyHandler;
    this.mode = options.mode ?? 'mock';
    this.model = options.model ?? 'scripted-model';
  }

  async analyze(input: AnalysisInput): Promise<unknown> {
    this.analyzeCalls += 1;
    this.analyzeInputs.push(input);
    return this.analyzeHandler(input);
  }

  async verify(input: VerificationInput): Promise<unknown> {
    this.verifyCalls += 1;
    this.verifyInputs.push(input);
    return this.verifyHandler(input);
  }
}

export function approveAll(input: VerificationInput): { verdicts: Array<{ actionId: string; verdict: 'approved'; reason: string }> } {
  return {
    verdicts: input.actions.map((action) => ({
      actionId: action.actionId,
      verdict: 'approved' as const,
      reason: `scripted approval for ${action.type}`,
    })),
  };
}
