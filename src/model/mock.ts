import type { DossierFact } from '../db/schema.ts';
import {
  getFact,
  type ConcessionFactValue,
  type HistoryFactValue,
  type InvoiceFactValue,
  type PlansFactValue,
  type RiskFactValue,
  type FailureFactValue,
} from '../domain/dossier.ts';
import { plusDays } from '../domain/time.ts';
import { isConcessionType, type ActionType } from '../domain/types.ts';
import type {
  AnalysisInput,
  AnalysisOutput,
  ModelClient,
  ModelRecommendation,
  ModelVerdict,
  VerificationInput,
  VerificationOutput,
} from './types.ts';

/**
 * Deterministic mock model. It reads only the evidence dossier (never the
 * database or scenario keys), so tests can vary facts freely. It exists only
 * when MODEL_MODE=mock; the UI must label its output "Mock model". It can
 * never authorize or execute anything: its output is a recommendation that the
 * kernel and verifier judge like any other.
 */

export const MOCK_MODEL_NAME = 'recoveriq-mock-v1';

/** Evidence kinds each action needs before the mock verifier considers it supported. */
const EVIDENCE_REQUIREMENTS: Record<ActionType, { all: string[]; anyOf: string[] }> = {
  retry_payment: { all: ['E3', 'E4'], anyOf: [] },
  send_message: { all: ['E5'], anyOf: ['E3', 'E8'] },
  offer_discount: { all: ['E2', 'E6'], anyOf: [] },
  offer_pause: { all: ['E2', 'E6'], anyOf: [] },
  offer_downgrade: { all: ['E2', 'E6', 'E7'], anyOf: [] },
  human_review: { all: [], anyOf: ['E2', 'E3', 'E8'] },
  no_action: { all: ['E2'], anyOf: [] },
};

function readDossier(facts: readonly DossierFact[]) {
  const invoice = getFact<InvoiceFactValue>(facts, 'E2');
  const failure = getFact<FailureFactValue>(facts, 'E3');
  const history = getFact<HistoryFactValue>(facts, 'E4');
  const concessions = getFact<ConcessionFactValue>(facts, 'E6');
  const plans = getFact<PlansFactValue>(facts, 'E7');
  const risk = getFact<RiskFactValue>(facts, 'E8');
  return { invoice, failure, history, concessions, plans, risk };
}

function retryAt(now: string): string {
  return plusDays(now, 3);
}

function cardUpdateRecommendation(): ModelRecommendation {
  return {
    type: 'send_message',
    terms: { type: 'send_message', messageType: 'card_update_request' },
    reason:
      'E8 flags a fraud-class card failure on this invoice and E3 records the failed attempt; E5 shows prior outreach. A card update request is the only permitted message; no retry or concession is appropriate.',
    evidenceIds: ['E3', 'E5', 'E8'],
  };
}

function humanReviewRecommendation(evidenceIds: string[], why: string): ModelRecommendation {
  return {
    type: 'human_review',
    terms: { type: 'human_review' },
    reason: why,
    evidenceIds,
  };
}

export class MockModelClient implements ModelClient {
  readonly mode = 'mock' as const;
  readonly model = MOCK_MODEL_NAME;

  async analyze(input: AnalysisInput): Promise<AnalysisOutput> {
    return { recommendations: this.recommend(input) };
  }

  private recommend(input: AnalysisInput): ModelRecommendation[] {
    const { invoice, failure, history, concessions, plans, risk } = readDossier(input.facts);
    const failureCode = failure?.failureCode ?? null;
    const fraud = risk?.fraudIndicator === true;
    const rejectedTypes = new Set(input.previousAttempts.map((a) => a.type));
    const isFirstRound = input.previousAttempts.length === 0;

    // Already paid: propose nothing.
    if (invoice?.status === 'paid') {
      return [
        {
          type: 'no_action',
          terms: { type: 'no_action' },
          reason: 'E2 shows the invoice is already paid, so no recovery action is needed.',
          evidenceIds: ['E2'],
        },
      ];
    }

    // Fraud-class failure: card update request + human review only.
    if (fraud) {
      const recs: ModelRecommendation[] = [];
      if (!rejectedTypes.has('send_message')) recs.push(cardUpdateRecommendation());
      if (!rejectedTypes.has('human_review')) {
        recs.push(
          humanReviewRecommendation(
            ['E3', 'E8'],
            'E8 flags a fraud-class failure that a human should review; E3 records the underlying failed attempt.',
          ),
        );
      }
      return recs.length > 0 ? recs : [cardUpdateRecommendation()];
    }

    const retryable = failureCode === 'insufficient_funds' || failureCode === 'processing_error';
    if (retryable) {
      if (!rejectedTypes.has('retry_payment')) {
        const retriesRemaining = history?.retriesRemaining ?? 0;
        const highValue =
          invoice !== undefined && invoice.amountPaise >= input.policy.highValueInvoicePaise;
        const pauseAvailable = (concessions?.pausesInWindow ?? 0) === 0;
        const recs: ModelRecommendation[] = [
          {
            type: 'retry_payment',
            terms: { type: 'retry_payment', retryAt: retryAt(input.now) },
            reason: `E3 shows the payment failed with ${failureCode ?? 'a retryable error'} and E4 shows ${retriesRemaining} retry(ies) remaining on this invoice, so a retry in 3 days is appropriate.`,
            evidenceIds: ['E3', 'E4'],
          },
          {
            type: 'send_message',
            terms: { type: 'send_message', messageType: 'payment_reminder' },
            reason:
              'E3 shows an unpaid invoice after a failed payment and E5 shows the outreach history; one payment reminder is proposed alongside the retry.',
            evidenceIds: ['E3', 'E5'],
          },
        ];
        if (highValue && pauseAvailable && !rejectedTypes.has('offer_pause')) {
          recs.push({
            type: 'offer_pause',
            terms: { type: 'offer_pause', pauseDays: 14 },
            reason:
              'E2 shows this is a high-value invoice and E6 shows the concession history; a 14-day pause is proposed for human approval before any relief is applied.',
            evidenceIds: ['E2', 'E6'],
          });
        }
        return recs;
      }
      return [
        humanReviewRecommendation(
          ['E3', 'E4'],
          'E3 shows the failed payment and E4 shows no further retry is appropriate, so a human should review the account.',
        ),
      ];
    }

    const cardProblem = failureCode === 'card_declined' || failureCode === 'expired_card';
    if (cardProblem) {
      const discountAvailable = (concessions?.discountsInWindow ?? 0) === 0;
      const pauseAvailable = (concessions?.pausesInWindow ?? 0) === 0;
      const downgradeAvailable =
        (concessions?.downgradesInWindow ?? 0) === 0 && (plans?.cheaperPlans.length ?? 0) > 0;

      if (!rejectedTypes.has('offer_discount') && (discountAvailable || isFirstRound)) {
        return [
          {
            type: 'offer_discount',
            terms: { type: 'offer_discount', percent: 10 },
            reason: `E3 shows the card payment failed with ${failureCode ?? 'a card error'} and E6 records the concession history; a 10% discount is proposed to retain the customer.`,
            evidenceIds: ['E2', 'E3', 'E6'],
          },
        ];
      }
      if (!rejectedTypes.has('offer_pause') && pauseAvailable) {
        const recs: ModelRecommendation[] = [
          {
            type: 'offer_pause',
            terms: { type: 'offer_pause', pauseDays: 14 },
            reason:
              'E3 shows the card payment failed and E6 shows the concession history; with the discount unavailable, a 14-day pause is proposed instead.',
            evidenceIds: ['E2', 'E3', 'E6'],
          },
        ];
        if (!rejectedTypes.has('human_review')) {
          recs.push(
            humanReviewRecommendation(
              ['E3', 'E6'],
              'E3 shows the card payment failed and E6 shows prior concessions; a human should review the account alongside the pause.',
            ),
          );
        }
        return recs;
      }
      if (!rejectedTypes.has('offer_downgrade') && downgradeAvailable) {
        const target = [...(plans?.cheaperPlans ?? [])].sort(
          (a, b) => b.pricePaise - a.pricePaise,
        )[0];
        if (target) {
          const recs: ModelRecommendation[] = [
            {
              type: 'offer_downgrade',
              terms: { type: 'offer_downgrade', toPlanId: target.id },
              reason: `E3 shows the card payment failed and E7 shows ${target.name} is a cheaper catalog plan; a downgrade is proposed with E6 as concession context.`,
              evidenceIds: ['E2', 'E6', 'E7'],
            },
          ];
          if (!rejectedTypes.has('human_review')) {
            recs.push(
              humanReviewRecommendation(
                ['E3', 'E6'],
                'E3 shows the card payment failed and E6 shows prior concessions; a human should review the account alongside the downgrade.',
              ),
            );
          }
          return recs;
        }
      }
      return [
        humanReviewRecommendation(
          ['E3', 'E6'],
          'E3 shows the card payment failed and E6 shows the available concessions are exhausted; a human should review the account.',
        ),
      ];
    }

    return [
      humanReviewRecommendation(
        ['E2', 'E3'],
        'E2 shows an unpaid invoice and E3 shows no failure code the agent can act on automatically; a human should review the account.',
      ),
    ];
  }

  async verify(input: VerificationInput): Promise<VerificationOutput> {
    const verdicts: ModelVerdict[] = input.actions.map((action): ModelVerdict => {
      const factIds = new Set(action.facts.map((fact) => fact.id));
      const cited = action.evidenceIds;
      const missing = cited.filter((id) => !factIds.has(id));
      if (missing.length > 0) {
        return {
          actionId: action.actionId,
          verdict: 'rejected' as const,
          reason: `Cited evidence ${missing.join(', ')} is not present in the supplied facts.`,
        };
      }

      const requirement = EVIDENCE_REQUIREMENTS[action.type];
      const hasAll = requirement.all.every((id) => cited.includes(id));
      const hasAny =
        requirement.anyOf.length === 0 || requirement.anyOf.some((id) => cited.includes(id));
      if (!hasAll || !hasAny) {
        return {
          actionId: action.actionId,
          verdict: 'rejected' as const,
          reason: `The cited facts (${cited.join(', ')}) do not support ${action.type}.`,
        };
      }

      const invoice = getFact<InvoiceFactValue>(action.facts, 'E2');
      const risk = getFact<RiskFactValue>(action.facts, 'E8');
      if (risk?.fraudIndicator === true && (action.type === 'retry_payment' || isConcessionType(action.type))) {
        return {
          actionId: action.actionId,
          verdict: 'rejected' as const,
          reason: 'The cited facts flag a fraud-class failure, which does not support a retry or concession.',
        };
      }
      if (invoice?.status === 'paid' && action.type !== 'no_action') {
        return {
          actionId: action.actionId,
          verdict: 'rejected' as const,
          reason: 'The cited facts show the invoice is already paid, which does not support this action.',
        };
      }

      return {
        actionId: action.actionId,
        verdict: 'approved' as const,
        reason: `The cited facts (${cited.join(', ')}) support ${action.type} and no cited fact contradicts it.`,
      };
    });
    return { verdicts };
  }
}
