import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Db, TraceActor, TraceStep } from '../db/schema.ts';

/**
 * Agent trace helpers. Every step of a case records a row with sanitized
 * input/output, a decision, a reason and a duration measured with a real
 * timer (performance.now). Secrets and card-like fields are redacted before
 * anything is stored.
 */

const REDACTED_KEY = /(api[_-]?key|secret|password|authorization|token|cookie|card[_-]?number|cvv|pan)/i;
const MAX_STRING = 4000;
const MAX_ARRAY = 50;
const MAX_DEPTH = 8;

export function sanitizeForTrace(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…[truncated]` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return '[unserializable]';
  if (depth >= MAX_DEPTH) return '[max-depth]';
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY).map((item) => sanitizeForTrace(item, depth + 1));
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      output[key] = REDACTED_KEY.test(key) ? '[redacted]' : sanitizeForTrace(entry, depth + 1);
    }
    return output;
  }
  return String(value);
}

/** Real timer; returns elapsed milliseconds (rounded) when called. */
export function startTimer(): () => number {
  const startedAt = performance.now();
  return () => Math.max(0, Math.round(performance.now() - startedAt));
}

export interface AppendTraceInput {
  caseId: string;
  step: TraceStep;
  actor: TraceActor;
  input?: unknown;
  output?: unknown;
  decision?: string | null;
  reason?: string | null;
  durationMs?: number;
  now: string;
}

export async function appendTrace(db: Db, input: AppendTraceInput): Promise<void> {
  const maxRow = await db
    .selectFrom('agent_traces')
    .select(sql<number | string | null>`coalesce(max(seq), 0)`.as('max_seq'))
    .where('case_id', '=', input.caseId)
    .executeTakeFirst();
  const seq = Number(maxRow?.max_seq ?? 0) + 1;
  await db
    .insertInto('agent_traces')
    .values({
      id: `trc_${randomUUID()}`,
      case_id: input.caseId,
      seq,
      step: input.step,
      actor: input.actor,
      input: sanitizeForTrace(input.input),
      output: sanitizeForTrace(input.output),
      decision: input.decision ?? null,
      reason: input.reason ?? null,
      duration_ms: Math.max(0, Math.round(input.durationMs ?? 0)),
      created_at: input.now,
    })
    .execute();
}
