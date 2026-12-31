import OpenAI from 'openai';
import type {
  AnalysisInput,
  ModelClient,
  VerificationInput,
} from './types.ts';
import { ModelError } from './types.ts';
import { POLICY } from '../domain/policy/config.ts';

/**
 * Live Grok client (xAI OpenAI-compatible endpoint). Server-only: the API key
 * comes from process.env and is never logged, traced or returned. It is used
 * only when MODEL_MODE=live; the factory never falls back to or from mock.
 */

export const XAI_BASE_URL = 'https://api.x.ai/v1';
export const DEFAULT_XAI_MODEL = 'grok-4.5';

const ANALYSIS_SYSTEM_PROMPT = [
  'You are a billing recovery analyst for a subscription business.',
  'You receive an evidence dossier as JSON. Recommend recovery actions as strict JSON:',
  '{"recommendations":[{"type":"<action type>","terms":{...},"reason":"<why, citing evidence ids like E3>","evidenceIds":["E3"]}]}',
  'Allowed action types and terms:',
  '- retry_payment: {"type":"retry_payment","retryAt":"<ISO-8601 UTC>"}',
  '- send_message: {"type":"send_message","messageType":"payment_reminder|card_update_request|discount_offer|plan_change_offer"}',
  '- offer_discount: {"type":"offer_discount","percent":<number>}',
  '- offer_pause: {"type":"offer_pause","pauseDays":<integer>}',
  '- offer_downgrade: {"type":"offer_downgrade","toPlanId":"<plan id from the catalog fact>"}',
  '- human_review: {"type":"human_review"}',
  '- no_action: {"type":"no_action"}',
  'Rules you must respect: cite only evidence ids present in the dossier; never write customer-facing message text (choose only a message type);',
  'if the dossier shows a fraud-class failure code, only a card_update_request message and human_review are acceptable;',
  'if the invoice is already paid, recommend no_action; never recommend more than 4 actions; return JSON only.',
  'A deterministic policy kernel and verifier will judge your recommendations and may reject them; you cannot authorize or execute anything.',
].join(' ');

const VERIFIER_SYSTEM_PROMPT = [
  'You are a strict verifier. For each proposed action you receive only the action type, its terms, the evidence ids it cites and the cited facts.',
  'Decide whether those facts support the action. Do not invent facts, do not change the action, do not add or remove actions.',
  'Return strict JSON: {"verdicts":[{"actionId":"<id>","verdict":"approved|rejected|held","reason":"<short reason>"}]} with exactly one verdict per action.',
  'Approve only when the cited facts directly support the action and nothing in them contradicts it.',
  'Reject when the cited facts are irrelevant, insufficient or contradict the action (for example a retry or concession on a fraud-class failure, or any action on an already-paid invoice other than no_action).',
  'Use held only when the facts are too ambiguous to approve or reject. Return JSON only.',
].join(' ');

export interface GrokClientOptions {
  apiKey: string;
  model: string;
  baseURL?: string;
  /** Test seam: inject an OpenAI-compatible client factory (no network in tests). */
  clientFactory?: (config: { apiKey: string; baseURL: string }) => OpenAI;
}

function analysisPayload(input: AnalysisInput): unknown {
  return {
    now: input.now,
    round: input.round,
    facts: input.facts,
    previousRejectedAttempts: input.previousAttempts,
    policy: input.policy,
  };
}

function verificationPayload(input: VerificationInput): unknown {
  // Only action, terms, cited ids and cited facts; analysis prose is never included.
  return {
    actions: input.actions.map((action) => ({
      actionId: action.actionId,
      type: action.type,
      terms: action.terms,
      evidenceIds: action.evidenceIds,
      facts: action.facts,
    })),
  };
}

export class GrokModelClient implements ModelClient {
  readonly mode = 'live' as const;
  readonly model: string;
  private readonly client: OpenAI;

  constructor(options: GrokClientOptions) {
    if (!options.apiKey) throw new ModelError('MODEL_CONFIG', 'XAI_API_KEY is required for live mode');
    this.model = options.model;
    const baseURL = options.baseURL ?? XAI_BASE_URL;
    this.client = options.clientFactory
      ? options.clientFactory({ apiKey: options.apiKey, baseURL })
      : new OpenAI({ apiKey: options.apiKey, baseURL });
  }

  async analyze(input: AnalysisInput): Promise<unknown> {
    return this.chat(ANALYSIS_SYSTEM_PROMPT, JSON.stringify(analysisPayload(input)));
  }

  async verify(input: VerificationInput): Promise<unknown> {
    return this.chat(VERIFIER_SYSTEM_PROMPT, JSON.stringify(verificationPayload(input)));
  }

  private async chat(system: string, user: string): Promise<unknown> {
    let content: string | null | undefined;
    try {
      const completion = await this.client.chat.completions.create({
        model: this.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        response_format: { type: 'json_object' },
        reasoning_effort: 'low',
        max_tokens: 1200,
      });
      content = completion.choices[0]?.message?.content;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Never include request headers or the API key in errors/traces.
      throw new ModelError('MODEL_ERROR', `Grok request failed: ${message}`);
    }
    if (typeof content !== 'string' || content.trim().length === 0) {
      throw new ModelError('MODEL_ERROR', 'Grok returned an empty response');
    }
    const cleaned = content
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '');
    try {
      return JSON.parse(cleaned) as unknown;
    } catch {
      throw new ModelError('MODEL_ERROR', 'Grok response was not valid JSON');
    }
  }
}

export function policyLimitsForModel() {
  return {
    discountMaxPercent: POLICY.discount.maxPercent,
    discountApprovalAbovePaise: POLICY.discount.approvalAbovePaise,
    pauseMaxDays: POLICY.pause.maxDays,
    highValueInvoicePaise: POLICY.highValueInvoicePaise,
    retryMaxPerInvoice: POLICY.retry.maxPerInvoice,
    retryMinSpacingHours: POLICY.retry.minSpacingHours,
    messageMinSpacingHours: POLICY.message.minSpacingHours,
    concessionWindowMonths: POLICY.concession.windowMonths,
    allowedMessageTypes: POLICY.message.allowedTypes,
  };
}
