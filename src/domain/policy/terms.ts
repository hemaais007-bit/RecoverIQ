/**
 * Action terms: the exact parameters of each proposed action.
 *
 * Terms are the single source of truth for what an action would do. They are
 * validated with Zod (structurally) and hashed canonically so a human approval
 * is bound to the exact terms the person saw.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ACTION_TYPES, MESSAGE_TYPES, type ActionType, type MessageType } from '../types.ts';
import { POLICY } from './config.ts';

export const RetryPaymentTermsSchema = z.object({
  type: z.literal('retry_payment'),
  /** When the retry should be attempted (ISO-8601 UTC, computed from the simulated clock). */
  retryAt: z.iso.datetime(),
});

export const SendMessageTermsSchema = z.object({
  type: z.literal('send_message'),
  messageType: z.enum(MESSAGE_TYPES),
});

export const OfferDiscountTermsSchema = z.object({
  type: z.literal('offer_discount'),
  /** Percentage off the invoice. Bounds are enforced by the kernel so violations become rejections. */
  percent: z.number().finite(),
});

export const OfferPauseTermsSchema = z.object({
  type: z.literal('offer_pause'),
  pauseDays: z.number().finite(),
});

export const OfferDowngradeTermsSchema = z.object({
  type: z.literal('offer_downgrade'),
  toPlanId: z.string().min(1),
});

export const HumanReviewTermsSchema = z.object({
  type: z.literal('human_review'),
});

export const NoActionTermsSchema = z.object({
  type: z.literal('no_action'),
});

export const ActionTermsSchema = z.discriminatedUnion('type', [
  RetryPaymentTermsSchema,
  SendMessageTermsSchema,
  OfferDiscountTermsSchema,
  OfferPauseTermsSchema,
  OfferDowngradeTermsSchema,
  HumanReviewTermsSchema,
  NoActionTermsSchema,
]);

export type RetryPaymentTerms = z.infer<typeof RetryPaymentTermsSchema>;
export type SendMessageTerms = z.infer<typeof SendMessageTermsSchema>;
export type OfferDiscountTerms = z.infer<typeof OfferDiscountTermsSchema>;
export type OfferPauseTerms = z.infer<typeof OfferPauseTermsSchema>;
export type OfferDowngradeTerms = z.infer<typeof OfferDowngradeTermsSchema>;
export type HumanReviewTerms = z.infer<typeof HumanReviewTermsSchema>;
export type NoActionTerms = z.infer<typeof NoActionTermsSchema>;

export type ActionTerms =
  | RetryPaymentTerms
  | SendMessageTerms
  | OfferDiscountTerms
  | OfferPauseTerms
  | OfferDowngradeTerms
  | HumanReviewTerms
  | NoActionTerms;

export type ActionTermsFor<T extends ActionType> = Extract<ActionTerms, { type: T }>;

/** Schema for the terms of one specific action type (used when building proposals). */
export function termsSchemaFor<T extends ActionType>(type: T): z.ZodType<ActionTermsFor<T>> {
  switch (type) {
    case 'retry_payment':
      return RetryPaymentTermsSchema as unknown as z.ZodType<ActionTermsFor<T>>;
    case 'send_message':
      return SendMessageTermsSchema as unknown as z.ZodType<ActionTermsFor<T>>;
    case 'offer_discount':
      return OfferDiscountTermsSchema as unknown as z.ZodType<ActionTermsFor<T>>;
    case 'offer_pause':
      return OfferPauseTermsSchema as unknown as z.ZodType<ActionTermsFor<T>>;
    case 'offer_downgrade':
      return OfferDowngradeTermsSchema as unknown as z.ZodType<ActionTermsFor<T>>;
    case 'human_review':
      return HumanReviewTermsSchema as unknown as z.ZodType<ActionTermsFor<T>>;
    case 'no_action':
      return NoActionTermsSchema as unknown as z.ZodType<ActionTermsFor<T>>;
  }
}

/**
 * Deterministic JSON with object keys sorted recursively. Two terms objects
 * with the same content always produce the same string, regardless of the
 * order the keys were written in.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    // JSON has no NaN/Infinity; encode them distinctly so they never collide with a real number.
    return JSON.stringify(String(value));
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * SHA-256 of the canonical terms. An approval grant stores this hash; if the
 * action's terms change in any way, the hash no longer matches and the grant
 * is void.
 */
export function hashActionTerms(terms: ActionTerms | Record<string, unknown>): string {
  return createHash('sha256').update(canonicalJson(terms)).digest('hex');
}

/**
 * Deterministic idempotency key for an action. Every action has a unique id,
 * so the derived key is unique; resends of the same action reuse the same key.
 */
export function makeIdempotencyKey(actionId: string): string {
  return `${POLICY.idempotencyKeyPrefix}${actionId}`;
}

export const ACTION_TYPE_SET: ReadonlySet<string> = new Set(ACTION_TYPES);

export function isActionType(value: unknown): value is ActionType {
  return typeof value === 'string' && ACTION_TYPE_SET.has(value);
}

export type { MessageType };
