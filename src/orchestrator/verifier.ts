import type { CasesTable, Db, DossierFact, ProposedActionsTable } from '../db/schema.ts';
import type { VerifierVerdict } from '../domain/types.ts';
import {
  VerificationOutputSchema,
  type ModelClient,
  type VerificationActionInput,
} from '../model/types.ts';
import type { PolicyLimitsForModel } from '../model/types.ts';
import { policyLimitsForModel } from '../model/grok.ts';
import { appendTrace, sanitizeForTrace, startTimer } from './tracing.ts';
import { errorMessage } from '../tools/errors.ts';

/**
 * Verification step.
 *
 * 1. Code first checks that every cited evidence ID exists in the dossier.
 *    Actions citing unknown IDs are rejected by code alone.
 * 2. Remaining "passed" actions go to the model verifier in ONE call per
 *    round. The model sees only action id, type, terms and the cited facts —
 *    never the analysis reason prose — and returns approve / reject / hold
 *    per action. It cannot add, remove or alter actions.
 * 3. Output must cover every passed action exactly once; anything else is
 *    invalid model output (the caller holds the case).
 *
 * This module only produces verdicts; the caller applies them and handles
 * model failures, call caps and holds.
 */

export const MAX_ANALYSIS_CALLS = 3;
export const MAX_VERIFICATION_CALLS = 3;
export const MAX_MODEL_CALLS = 6;

export function modelActor(model: ModelClient, kind: 'analysis' | 'verification') {
  if (model.mode === 'mock') return 'mock' as const;
  return kind === 'analysis' ? ('grok' as const) : ('verifier' as const);
}

export interface VerifierVerdictEntry {
  actionId: string;
  verdict: VerifierVerdict;
  reason: string;
  source: 'code' | 'model';
}

export type VerifierRoundResult =
  | { status: 'no_candidates' }
  | { status: 'failed'; kind: 'cap' | 'model_failure' | 'invalid_output' | 'model_config'; message: string }
  | { status: 'verdicts'; verdicts: VerifierVerdictEntry[] };

export interface VerifyCandidatesInput {
  caseRow: CasesTable;
  candidates: ProposedActionsTable[];
  facts: DossierFact[];
  now: string;
  model: ModelClient;
}

/** Limits shown to the model (re-exported so the orchestrator can pass identical limits). */
export function analysisPolicyLimits(): PolicyLimitsForModel {
  return policyLimitsForModel();
}

export async function verifyCandidates(
  db: Db,
  input: VerifyCandidatesInput,
): Promise<VerifierRoundResult> {
  const { caseRow, candidates, facts, now, model } = input;
  if (candidates.length === 0) return { status: 'no_candidates' };

  const verdicts: VerifierVerdictEntry[] = [];
  const knownIds = new Set(facts.map((fact) => fact.id));
  const toJudge: ProposedActionsTable[] = [];

  for (const action of candidates) {
    const unknown = action.evidence_ids.filter((id) => !knownIds.has(id));
    if (unknown.length > 0) {
      const reason = `Cited evidence IDs not found in dossier: ${unknown.join(', ')}`;
      verdicts.push({ actionId: action.id, verdict: 'rejected', reason, source: 'code' });
      await appendTrace(db, {
        caseId: caseRow.id,
        step: 'verification_verdict',
        actor: 'code',
        input: { actionId: action.id, evidenceIds: action.evidence_ids },
        output: { verdict: 'rejected', reason },
        decision: 'rejected',
        reason,
        durationMs: 0,
        now,
      });
    } else {
      toJudge.push(action);
    }
  }

  if (toJudge.length === 0) return { status: 'verdicts', verdicts };

  const totalCalls = caseRow.analysis_calls + caseRow.verification_calls;
  if (caseRow.verification_calls >= MAX_VERIFICATION_CALLS || totalCalls >= MAX_MODEL_CALLS) {
    return {
      status: 'failed',
      kind: 'cap',
      message: `Model call cap reached before verification (analysis calls ${caseRow.analysis_calls}, verification calls ${caseRow.verification_calls})`,
    };
  }

  // Count the call before invoking the model so failures and timeouts count too.
  await db
    .updateTable('cases')
    .set({ verification_calls: caseRow.verification_calls + 1 })
    .where('id', '=', caseRow.id)
    .execute();

  const verificationInput: { actions: VerificationActionInput[] } = {
    actions: toJudge.map((action) => ({
      actionId: action.id,
      type: action.type,
      terms: action.terms,
      evidenceIds: [...action.evidence_ids],
      facts: facts.filter((fact) => action.evidence_ids.includes(fact.id)),
    })),
  };

  const actor = modelActor(model, 'verification');
  const timer = startTimer();
  let raw: unknown;
  try {
    raw = await model.verify(verificationInput);
  } catch (error) {
    const durationMs = timer();
    const message = errorMessage(error);
    await appendTrace(db, {
      caseId: caseRow.id,
      step: 'verification_verdict',
      actor,
      input: verificationInput,
      output: { error: message },
      decision: 'model_error',
      reason: `Verifier model call failed: ${message}`,
      durationMs,
      now,
    });
    const isConfigError =
      error instanceof Error && (error as { code?: string }).code === 'MODEL_CONFIG';
    return {
      status: 'failed',
      kind: isConfigError ? 'model_config' : 'model_failure',
      message: `Verifier model call failed: ${message}`,
    };
  }

  const parsed = VerificationOutputSchema.safeParse(raw);
  if (!parsed.success) {
    const durationMs = timer();
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    await appendTrace(db, {
      caseId: caseRow.id,
      step: 'verification_verdict',
      actor,
      input: verificationInput,
      output: { invalidOutput: sanitizeForTrace(raw), issues },
      decision: 'invalid_output',
      reason: `Verifier output failed validation: ${issues}`,
      durationMs,
      now,
    });
    return { status: 'failed', kind: 'invalid_output', message: `Verifier output failed validation: ${issues}` };
  }

  const expectedIds = new Set(toJudge.map((action) => action.id));
  const seen = new Set<string>();
  let coverageError: string | null = null;
  for (const verdict of parsed.data.verdicts) {
    if (!expectedIds.has(verdict.actionId)) {
      coverageError = `Verifier returned a verdict for unknown action ${verdict.actionId}`;
      break;
    }
    if (seen.has(verdict.actionId)) {
      coverageError = `Verifier returned more than one verdict for action ${verdict.actionId}`;
      break;
    }
    seen.add(verdict.actionId);
  }
  if (!coverageError && seen.size !== expectedIds.size) {
    const missing = [...expectedIds].filter((id) => !seen.has(id));
    coverageError = `Verifier omitted verdict(s) for action(s): ${missing.join(', ')}`;
  }
  if (coverageError) {
    const durationMs = timer();
    await appendTrace(db, {
      caseId: caseRow.id,
      step: 'verification_verdict',
      actor,
      input: verificationInput,
      output: { invalidOutput: sanitizeForTrace(raw), coverageError },
      decision: 'invalid_output',
      reason: `Verifier output failed validation: ${coverageError}`,
      durationMs,
      now,
    });
    return { status: 'failed', kind: 'invalid_output', message: `Verifier output failed validation: ${coverageError}` };
  }

  const durationMs = timer();
  for (const verdict of parsed.data.verdicts) {
    verdicts.push({
      actionId: verdict.actionId,
      verdict: verdict.verdict,
      reason: verdict.reason,
      source: 'model',
    });
  }
  const counts = {
    approved: parsed.data.verdicts.filter((v) => v.verdict === 'approved').length,
    rejected: parsed.data.verdicts.filter((v) => v.verdict === 'rejected').length,
    held: parsed.data.verdicts.filter((v) => v.verdict === 'held').length,
  };
  await appendTrace(db, {
    caseId: caseRow.id,
    step: 'verification_verdict',
    actor,
    input: verificationInput,
    output: { verdicts: parsed.data.verdicts, counts },
    decision: 'verdicts',
    reason: `Verifier judged ${toJudge.length} action(s): ${counts.approved} approved, ${counts.rejected} rejected, ${counts.held} held`,
    durationMs,
    now,
  });

  return { status: 'verdicts', verdicts };
}

