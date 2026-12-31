import { z } from 'zod';
import type { DossierFact } from '../db/schema.ts';
import { ACTION_TYPES, type ActionType } from '../domain/types.ts';
import { ActionTermsSchema, type ActionTerms } from '../domain/policy/terms.ts';

/**
 * Shared contract between the orchestrator and any model client (mock or live
 * Grok). Model output is always untrusted data: it is returned raw and parsed
 * with these strict Zod schemas by the orchestrator before use.
 */

export const ModelRecommendationSchema = z
  .strictObject({
    type: z.enum(ACTION_TYPES),
    terms: ActionTermsSchema,
    reason: z.string().trim().min(1).max(1200),
    evidenceIds: z.array(z.string().trim().min(1).max(32)).min(1).max(12),
  })
  .superRefine((rec, ctx) => {
    if (rec.terms.type !== rec.type) {
      ctx.addIssue({
        code: 'custom',
        path: ['terms', 'type'],
        message: `terms.type (${rec.terms.type}) must equal type (${rec.type})`,
      });
    }
  });

export const AnalysisOutputSchema = z
  .strictObject({
    recommendations: z.array(ModelRecommendationSchema).min(1).max(5),
  });

export type ModelRecommendation = z.infer<typeof ModelRecommendationSchema>;
export type AnalysisOutput = z.infer<typeof AnalysisOutputSchema>;

export const VERDICT_VALUES = ['approved', 'rejected', 'held'] as const;

export const ModelVerdictSchema = z.strictObject({
  actionId: z.string().trim().min(1).max(120),
  verdict: z.enum(VERDICT_VALUES),
  reason: z.string().trim().min(1).max(1200),
});

export type ModelVerdict = z.infer<typeof ModelVerdictSchema>;

export const VerificationOutputSchema = z.strictObject({
  verdicts: z.array(ModelVerdictSchema).min(1).max(20),
});

export type VerificationOutput = z.infer<typeof VerificationOutputSchema>;

/** Kernel feedback for an action a previous analysis round proposed and the kernel rejected. */
export interface PriorAttempt {
  type: ActionType;
  terms: ActionTerms;
  outcome: 'rejected';
  codes: string[];
  messages: string[];
}

export interface PolicyLimitsForModel {
  discountMaxPercent: number;
  discountApprovalAbovePaise: number;
  pauseMaxDays: number;
  highValueInvoicePaise: number;
  retryMaxPerInvoice: number;
  retryMinSpacingHours: number;
  messageMinSpacingHours: number;
  concessionWindowMonths: number;
  allowedMessageTypes: readonly string[];
}

export interface AnalysisInput {
  now: string;
  round: number;
  facts: DossierFact[];
  previousAttempts: PriorAttempt[];
  policy: PolicyLimitsForModel;
}

/**
 * What the verifier may see: the action (type + terms), the evidence ids it
 * cites and the cited facts only. It never receives the analysis `reason`
 * prose, and it cannot add, remove or alter actions.
 */
export interface VerificationActionInput {
  actionId: string;
  type: ActionType;
  terms: ActionTerms;
  evidenceIds: string[];
  facts: DossierFact[];
}

export interface VerificationInput {
  actions: VerificationActionInput[];
}

export interface ModelClient {
  readonly mode: 'mock' | 'live';
  readonly model: string;
  /** Returns raw JSON-shaped output; the orchestrator validates it with AnalysisOutputSchema. */
  analyze(input: AnalysisInput): Promise<unknown>;
  /** Returns raw JSON-shaped output; the orchestrator validates it with VerificationOutputSchema. */
  verify(input: VerificationInput): Promise<unknown>;
}

export class ModelError extends Error {
  readonly code: 'MODEL_ERROR' | 'MODEL_CONFIG';
  constructor(code: 'MODEL_ERROR' | 'MODEL_CONFIG', message: string) {
    super(message);
    this.name = 'ModelError';
    this.code = code;
  }
}
