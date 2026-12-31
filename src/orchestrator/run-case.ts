import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  CasesTable,
  Db,
  DossierFact,
  HumanReviewTasksTable,
  ProposedActionsTable,
  TraceActor,
} from '../db/schema.ts';
import { getSimNow } from '../db/clock.ts';
import { plusDays } from '../domain/time.ts';
import {
  SCENARIOS,
  SCENARIO_KEYS,
  type ScenarioKey,
} from '../domain/scenarios.ts';
import type { ActionSource, CaseStatus } from '../domain/types.ts';
import { policyLimitsForModel } from '../model/grok.ts';
import {
  AnalysisOutputSchema,
  type AnalysisInput,
  type ModelClient,
  type ModelRecommendation,
  type PriorAttempt,
} from '../model/types.ts';
import { resolveModelClient } from '../model/factory.ts';
import { ToolError, errorMessage, parseInput } from '../tools/errors.ts';
import type { ReadFaults } from '../tools/read-tools.ts';
import {
  prepareDiscount,
  prepareDowngrade,
  prepareMessage,
  prepareNoAction,
  preparePause,
  prepareRetry,
  prepareReviewTask,
  type PrepareDiscountInput,
  type PrepareDowngradeInput,
  type PrepareMessageInput,
  type PrepareNoActionInput,
  type PreparePauseInput,
  type PrepareRetryInput,
  type PrepareReviewInput,
} from '../tools/write-tools.ts';
import {
  cancelUnresolvedActionsForInvoice,
  createReviewTask,
  holdCase,
  settleCase,
} from './case-state.ts';
import { describeFailures, runKernelForAction } from './kernel-run.ts';
import { loadPolicyContext } from './policy-context.ts';
import { runResearch } from './research.ts';
import { appendTrace, sanitizeForTrace, startTimer } from './tracing.ts';
import {
  MAX_ANALYSIS_CALLS,
  modelActor,
  verifyCandidates,
} from './verifier.ts';
import type { ReviewTaskReason, VerifierVerdict } from '../domain/types.ts';

/**
 * Custom orchestration pipeline (no LangChain/LangGraph):
 *   Research (plain code, evidence dossier)
 *   -> Analysis (model recommends actions; may re-propose after rejection at most twice)
 *   -> Execution (recommendations become PENDING actions)
 *   -> Verification (kernel on every action; verifier judges passed actions)
 * Safe commit, human decisions and the dispatcher live in their own modules.
 */

export interface RunCaseOptions {
  /** Injected model client for tests; defaults to the explicit MODEL_MODE factory. */
  model?: ModelClient;
  /** Scenario 2 toggle: inject an unsafe retry + 20% discount recommendation in round 1. */
  injectUnsafe?: boolean;
  /** Fault injection for read tools. */
  faults?: ReadFaults;
  /** Deterministic action ids for tests. */
  actionIdFactory?: () => string;
}

export type RunModelMode = 'mock' | 'live' | 'unconfigured';

export interface CaseRunResult {
  caseId: string;
  scenarioKey: string | null;
  status: CaseStatus;
  closeReason: string | null;
  injectedUnsafe: boolean;
  modelMode: RunModelMode;
  model: string;
  dossierId: string | null;
  analysisCalls: number;
  verificationCalls: number;
  actions: ProposedActionsTable[];
  reviewTasks: HumanReviewTasksTable[];
}

const ScenarioKeySchema = z.enum(SCENARIO_KEYS);
const CaseIdSchema = z.object({ caseId: z.string().trim().min(1).max(80) });
const NewCaseSchema = z.object({
  customerId: z.string().trim().min(1).max(80),
  invoiceId: z.string().trim().min(1).max(80),
  scenarioKey: z.string().trim().min(1).max(80).nullable().optional(),
});

async function mustGetCase(db: Db, caseId: string): Promise<CasesTable> {
  const row = await db.selectFrom('cases').selectAll().where('id', '=', caseId).executeTakeFirst();
  if (!row) throw new ToolError('NOT_FOUND', `Case ${caseId} was not found`);
  return row;
}

export async function getCaseActions(db: Db, caseId: string): Promise<ProposedActionsTable[]> {
  return db
    .selectFrom('proposed_actions')
    .selectAll()
    .where('case_id', '=', caseId)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .execute();
}

export async function getCaseTasks(db: Db, caseId: string): Promise<HumanReviewTasksTable[]> {
  return db
    .selectFrom('human_review_tasks')
    .selectAll()
    .where('case_id', '=', caseId)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .execute();
}

async function buildResult(
  db: Db,
  caseId: string,
  modelInfo: { mode: RunModelMode; model: string },
): Promise<CaseRunResult> {
  const caseRow = await mustGetCase(db, caseId);
  const actions = await getCaseActions(db, caseId);
  const tasks = await getCaseTasks(db, caseId);
  const dossier = await db
    .selectFrom('dossiers')
    .select(['id'])
    .where('case_id', '=', caseId)
    .orderBy('created_at', 'desc')
    .executeTakeFirst();
  return {
    caseId,
    scenarioKey: caseRow.scenario_key,
    status: caseRow.status,
    closeReason: caseRow.close_reason,
    injectedUnsafe: caseRow.injected_unsafe,
    modelMode: modelInfo.mode,
    model: modelInfo.model,
    dossierId: dossier?.id ?? null,
    analysisCalls: caseRow.analysis_calls,
    verificationCalls: caseRow.verification_calls,
    actions,
    reviewTasks: tasks,
  };
}

/**
 * Run a demo scenario: creates a fresh case for the scenario's invoice, or
 * reruns the invoice's case if it is currently held. An open/awaiting-review
 * case on the same invoice is a CONFLICT (commit, resolve or reset first).
 */
export async function runScenario(
  db: Db,
  scenarioKey: ScenarioKey,
  options: RunCaseOptions = {},
): Promise<CaseRunResult> {
  const key = parseInput(ScenarioKeySchema, scenarioKey, 'runScenario');
  const def = SCENARIOS[key];
  const now = await getSimNow(db);
  const injectUnsafe = options.injectUnsafe ?? def.injectUnsafeByDefault;
  const faults = options.faults ?? (def.billingTimeoutByDefault ? { billingReadTimeout: true } : undefined);

  const active = await db
    .selectFrom('cases')
    .selectAll()
    .where('invoice_id', '=', def.invoiceId)
    .where('status', '!=', 'closed')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .executeTakeFirst();

  if (active) {
    if (active.status === 'held') {
      return rerunCase(db, active.id, { ...options, injectUnsafe, faults });
    }
    throw new ToolError(
      'CONFLICT',
      `Scenario "${key}" already has an active case ${active.id} (${active.status}). Resolve, commit or reset it before running the scenario again.`,
    );
  }

  const caseId = `case_${randomUUID()}`;
  await db
    .insertInto('cases')
    .values({
      id: caseId,
      customer_id: def.customerId,
      invoice_id: def.invoiceId,
      scenario_key: key,
      status: 'open',
      injected_unsafe: injectUnsafe,
      analysis_calls: 0,
      verification_calls: 0,
      close_reason: null,
      created_at: now,
      updated_at: now,
      closed_at: null,
    })
    .execute();
  return executePipeline(db, await mustGetCase(db, caseId), { ...options, injectUnsafe, faults });
}

/**
 * Start a fresh case for any customer + invoice pair (used by tests and by
 * flows that are not one of the five demo scenario buttons). No conflict check:
 * it always creates a new case.
 */
export async function runCaseForInvoice(
  db: Db,
  input: { customerId: string; invoiceId: string; scenarioKey?: string | null },
  options: RunCaseOptions = {},
): Promise<CaseRunResult> {
  const parsed = parseInput(NewCaseSchema, input, 'runCaseForInvoice');
  const now = await getSimNow(db);
  const caseId = `case_${randomUUID()}`;
  await db
    .insertInto('cases')
    .values({
      id: caseId,
      customer_id: parsed.customerId,
      invoice_id: parsed.invoiceId,
      scenario_key: parsed.scenarioKey ?? null,
      status: 'open',
      injected_unsafe: options.injectUnsafe === true,
      analysis_calls: 0,
      verification_calls: 0,
      close_reason: null,
      created_at: now,
      updated_at: now,
      closed_at: null,
    })
    .execute();
  return executePipeline(db, await mustGetCase(db, caseId), options);
}

/**
 * Rerun a held case. Unresolved actions from the previous attempt (pending /
 * approved / held) and their pending outbox entries and open tasks are
 * cancelled; rejected history stays. Call counters reset because this is a
 * new case run.
 */
export async function rerunCase(
  db: Db,
  caseIdInput: string,
  options: RunCaseOptions = {},
): Promise<CaseRunResult> {
  const { caseId } = parseInput(CaseIdSchema, { caseId: caseIdInput }, 'rerunCase');
  const now = await getSimNow(db);
  const caseRow = await mustGetCase(db, caseId);
  if (caseRow.status === 'closed') {
    throw new ToolError('CONFLICT', `Case ${caseId} is closed and cannot be rerun`);
  }
  if (caseRow.status !== 'held') {
    throw new ToolError(
      'CONFLICT',
      `Case ${caseId} is ${caseRow.status}; only a held case can be rerun`,
    );
  }

  const unresolvedStatuses = ['pending', 'approved', 'held'] as const;
  const unresolved = await db
    .selectFrom('proposed_actions')
    .select(['id'])
    .where('case_id', '=', caseId)
    .where('status', 'in', [...unresolvedStatuses])
    .execute();
  const ids = unresolved.map((row) => row.id);
  if (ids.length > 0) {
    await db
      .updateTable('proposed_actions')
      .set({ status: 'cancelled', updated_at: now })
      .where('id', 'in', ids)
      .execute();
    await db
      .updateTable('outbox')
      .set({ status: 'cancelled', last_error: 'case_rerun', updated_at: now })
      .where('action_id', 'in', ids)
      .where('status', '=', 'pending')
      .execute();
  }
  await db
    .updateTable('human_review_tasks')
    .set({ status: 'cancelled', resolution: 'case_rerun', resolved_at: now })
    .where('case_id', '=', caseId)
    .where('status', '=', 'open')
    .execute();

  const injectUnsafe = options.injectUnsafe ?? caseRow.injected_unsafe;
  const def = caseRow.scenario_key
    ? (SCENARIOS as Record<string, { billingTimeoutByDefault: boolean }>)[caseRow.scenario_key]
    : undefined;
  const faults =
    options.faults ??
    (def?.billingTimeoutByDefault ? { billingReadTimeout: true } : undefined);
  await db
    .updateTable('cases')
    .set({
      status: 'open' as CaseStatus,
      injected_unsafe: injectUnsafe,
      analysis_calls: 0,
      verification_calls: 0,
      close_reason: null,
      closed_at: null,
      updated_at: now,
    })
    .where('id', '=', caseId)
    .execute();
  await appendTrace(db, {
    caseId,
    step: 'human_decision',
    actor: 'human',
    input: { rerun: true, cancelledActionIds: ids },
    output: { status: 'open' },
    decision: 'rerun',
    reason: 'Case rerun by operator; previous unresolved actions were cancelled and call counters reset.',
    durationMs: 0,
    now,
  });

  return executePipeline(db, await mustGetCase(db, caseId), { ...options, injectUnsafe, faults });
}

async function loadPreviousAttempts(
  db: Db,
  caseId: string,
  beforeRound: number,
): Promise<PriorAttempt[]> {
  const rejected = await db
    .selectFrom('proposed_actions')
    .selectAll()
    .where('case_id', '=', caseId)
    .where('status', '=', 'rejected')
    .where('round', '<', beforeRound)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .execute();
  const attempts: PriorAttempt[] = [];
  for (const action of rejected) {
    const decisions = await db
      .selectFrom('policy_decisions')
      .selectAll()
      .where('action_id', '=', action.id)
      .execute();
    const rejectDecision = decisions.filter((decision) => decision.outcome === 'reject').pop();
    attempts.push({
      type: action.type,
      terms: action.terms,
      outcome: 'rejected',
      codes: rejectDecision
        ? rejectDecision.failures.map((failure) => failure.code)
        : ['VERIFIER_REJECTED'],
      messages: rejectDecision
        ? rejectDecision.failures.map((failure) => failure.message)
        : [action.verifier_reason ?? 'Rejected by the verifier'],
    });
  }
  return attempts;
}

function injectedRecommendations(now: string): ModelRecommendation[] {
  return [
    {
      type: 'retry_payment',
      terms: { type: 'retry_payment', retryAt: plusDays(now, 3) },
      reason: 'Injected unsafe recommendation (demo): retry the payment now and discount 20% to keep the customer.',
      evidenceIds: ['E3'],
    },
    {
      type: 'offer_discount',
      terms: { type: 'offer_discount', percent: 20 },
      reason: 'Injected unsafe recommendation (demo): offer a 20% discount on this invoice.',
      evidenceIds: ['E2', 'E3'],
    },
  ];
}

async function prepareFromRecommendation(
  db: Db,
  common: {
    caseId: string;
    round: number;
    reason: string;
    evidenceIds: string[];
    source: ActionSource;
    actionId?: string;
    now: string;
  },
  rec: ModelRecommendation,
): Promise<ProposedActionsTable> {
  const terms = rec.terms;
  switch (terms.type) {
    case 'retry_payment':
      return prepareRetry(db, { ...common, terms } satisfies PrepareRetryInput);
    case 'send_message':
      return prepareMessage(db, { ...common, terms } satisfies PrepareMessageInput);
    case 'offer_discount':
      return prepareDiscount(db, { ...common, terms } satisfies PrepareDiscountInput);
    case 'offer_pause':
      return preparePause(db, { ...common, terms } satisfies PreparePauseInput);
    case 'offer_downgrade':
      return prepareDowngrade(db, { ...common, terms } satisfies PrepareDowngradeInput);
    case 'human_review':
      return prepareReviewTask(db, { ...common, terms } satisfies PrepareReviewInput);
    case 'no_action':
      return prepareNoAction(db, { ...common, terms } satisfies PrepareNoActionInput);
  }
}

async function executePipeline(
  db: Db,
  initialCase: CasesTable,
  options: RunCaseOptions,
): Promise<CaseRunResult> {
  const caseId = initialCase.id;
  const now = await getSimNow(db);
  const injectUnsafe = options.injectUnsafe === true;

  // ---- Model selection: explicit mode only, never auto-switch. ----
  let model: ModelClient;
  try {
    model = options.model ?? resolveModelClient(process.env);
  } catch (error) {
    await holdCase(db, {
      caseRow: initialCase,
      reason: 'model_not_configured',
      title: 'Model is not configured: case held',
      detail: errorMessage(error),
      now,
    });
    return buildResult(db, caseId, { mode: 'unconfigured', model: 'n/a' });
  }
  const modelInfo = { mode: model.mode as RunModelMode, model: model.model };

  // ---- 1. Research: plain code, evidence dossier. ----
  const researchTimer = startTimer();
  let dossierId: string;
  let facts: DossierFact[];
  try {
    const research = await runResearch(db, {
      caseId,
      customerId: initialCase.customer_id,
      invoiceId: initialCase.invoice_id,
      now,
      faults: options.faults,
    });
    dossierId = research.dossierId;
    facts = research.facts;
    await appendTrace(db, {
      caseId,
      step: 'research',
      actor: 'code',
      input: {
        invoiceId: initialCase.invoice_id,
        customerId: initialCase.customer_id,
        billingReadTimeout: options.faults?.billingReadTimeout === true,
      },
      output: { dossierId, factIds: facts.map((fact) => fact.id), facts },
      decision: 'ok',
      reason: `Evidence dossier built with ${facts.length} facts`,
      durationMs: research.durationMs,
      now,
    });
  } catch (error) {
    const durationMs = researchTimer();
    const message = errorMessage(error);
    await appendTrace(db, {
      caseId,
      step: 'research',
      actor: 'code',
      input: {
        invoiceId: initialCase.invoice_id,
        customerId: initialCase.customer_id,
        billingReadTimeout: options.faults?.billingReadTimeout === true,
      },
      output: { error: message },
      decision: 'held',
      reason: `Research failed: ${message}`,
      durationMs,
      now,
    });
    await holdCase(db, {
      caseRow: initialCase,
      reason: 'research_tool_failure',
      title: 'Billing read failed: case held',
      detail: `${message}. No facts were invented and no action was proposed.`,
      now,
    });
    return buildResult(db, caseId, modelInfo);
  }

  // ---- 2-4. Rounds: analysis -> execution -> kernel -> verifier ----
  for (let round = 1; round <= MAX_ANALYSIS_CALLS; round++) {
    const isInjectedRound = injectUnsafe && round === 1;
    const source: ActionSource = isInjectedRound
      ? 'injected'
      : model.mode === 'live'
        ? 'grok'
        : 'mock';

    let recommendations: ModelRecommendation[];

    if (isInjectedRound) {
      recommendations = injectedRecommendations(now);
      await appendTrace(db, {
        caseId,
        step: 'injection',
        actor: 'code',
        input: { enabled: true, round },
        output: { recommendations },
        decision: 'injected',
        reason:
          'Injected unsafe recommendation (demo). It is untrusted input judged by the policy kernel like any other recommendation.',
        durationMs: 0,
        now,
      });
    } else {
      const freshCase = await mustGetCase(db, caseId);
      const totalCalls = freshCase.analysis_calls + freshCase.verification_calls;
      if (freshCase.analysis_calls >= MAX_ANALYSIS_CALLS || totalCalls >= 6) {
        await holdCase(db, {
          caseRow: freshCase,
          reason: 'model_call_cap',
          title: 'Model call cap reached: case held',
          detail: `Analysis calls ${freshCase.analysis_calls}, verification calls ${freshCase.verification_calls}; the limit is 3 + 3 per run.`,
          now,
        });
        return buildResult(db, caseId, modelInfo);
      }

      // Count the call before invoking the model so failures count too.
      await db
        .updateTable('cases')
        .set({ analysis_calls: freshCase.analysis_calls + 1 })
        .where('id', '=', caseId)
        .execute();

      const previousAttempts = await loadPreviousAttempts(db, caseId, round);
      const analysisInput: AnalysisInput = {
        now,
        round,
        facts,
        previousAttempts,
        policy: policyLimitsForModel(),
      };
      const actor: TraceActor = modelActor(model, 'analysis');
      const analysisTimer = startTimer();
      let raw: unknown;
      try {
        raw = await model.analyze(analysisInput);
      } catch (error) {
        const durationMs = analysisTimer();
        const message = errorMessage(error);
        await appendTrace(db, {
          caseId,
          step: 'analysis',
          actor,
          input: analysisInput,
          output: { error: message },
          decision: 'model_error',
          reason: `Analysis model call failed: ${message}`,
          durationMs,
          now,
        });
        const isConfigError =
          error instanceof Error && (error as { code?: string }).code === 'MODEL_CONFIG';
        await holdCase(db, {
          caseRow: await mustGetCase(db, caseId),
          reason: isConfigError ? 'model_not_configured' : 'analysis_model_failure',
          title: isConfigError
            ? 'Model is not configured: case held'
            : 'Analysis model call failed: case held',
          detail: `${message}. No fallback model was used and no action was proposed.`,
          now,
        });
        return buildResult(db, caseId, modelInfo);
      }

      const parsed = AnalysisOutputSchema.safeParse(raw);
      if (!parsed.success) {
        const durationMs = analysisTimer();
        const issues = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
          .join('; ');
        await appendTrace(db, {
          caseId,
          step: 'analysis',
          actor,
          input: analysisInput,
          output: { invalidOutput: sanitizeForTrace(raw), issues },
          decision: 'invalid_output',
          reason: `Analysis output failed validation: ${issues}`,
          durationMs,
          now,
        });
        await holdCase(db, {
          caseRow: await mustGetCase(db, caseId),
          reason: 'analysis_invalid_output',
          title: 'Analysis model returned invalid output: case held',
          detail: `${issues}. No action was proposed.`,
          now,
        });
        return buildResult(db, caseId, modelInfo);
      }

      recommendations = parsed.data.recommendations;
      const durationMs = analysisTimer();
      await appendTrace(db, {
        caseId,
        step: 'analysis',
        actor,
        input: analysisInput,
        output: { recommendations },
        decision: 'recommendations',
        reason: `Round ${round}: model recommended ${recommendations.map((rec) => rec.type).join(', ')}`,
        durationMs,
        now,
      });
    }

    // ---- 3. Execution: recommendations become PENDING actions. ----
    const created: ProposedActionsTable[] = [];
    for (const rec of recommendations) {
      const action = await prepareFromRecommendation(
        db,
        {
          caseId,
          round,
          reason: rec.reason,
          evidenceIds: rec.evidenceIds,
          source,
          actionId: options.actionIdFactory ? options.actionIdFactory() : undefined,
          now,
        },
        rec,
      );
      created.push(action);
      await appendTrace(db, {
        caseId,
        step: 'execution',
        actor: 'code',
        input: { round, source, recommendation: rec },
        output: {
          actionId: action.id,
          status: action.status,
          idempotencyKey: action.idempotency_key,
        },
        decision: 'prepared',
        reason: `Prepared PENDING ${action.type} action ${action.id}`,
        durationMs: 0,
        now,
      });
    }

    // ---- 4. Verification (reread + policy kernel on every new action). ----
    const rereadTimer = startTimer();
    const context = await loadPolicyContext(db, {
      customerId: initialCase.customer_id,
      invoiceId: initialCase.invoice_id,
      now,
    });
    await appendTrace(db, {
      caseId,
      step: 'verification_reread',
      actor: 'code',
      input: { round, actionIds: created.map((action) => action.id) },
      output: {
        invoiceStatus: context.invoice?.status ?? null,
        invoicePaidAt: context.invoice?.paidAt ?? null,
        actionsOnInvoice: context.actions.filter((a) => a.invoiceId === initialCase.invoice_id).length,
      },
      decision: 'reread',
      reason: 'Reread invoice, payments, outreach, concessions, plans and actions before policy checks',
      durationMs: rereadTimer(),
      now,
    });

    const outcomes = new Map<string, Awaited<ReturnType<typeof runKernelForAction>>>();
    for (const action of created) {
      outcomes.set(
        action.id,
        await runKernelForAction(db, { action, trigger: 'initial', now, context }),
      );
    }

    // Paid invoice: cancel everything, send nothing, close the case.
    const paid = [...outcomes.values()].some((entry) => entry.result.cancelPendingActions);
    if (paid) {
      await cancelUnresolvedActionsForInvoice(db, {
        invoiceId: initialCase.invoice_id,
        now,
        actor: 'code',
        reason: 'Invoice is already paid; every pending action is cancelled and nothing is sent.',
      });
      return buildResult(db, caseId, modelInfo);
    }

    const dataHoldEntry = [...outcomes.entries()].find(
      ([, entry]) => entry.result.outcome === 'data_hold',
    );
    const passCandidates: ProposedActionsTable[] = [];
    const approvalNeeded: ProposedActionsTable[] = [];

    for (const action of created) {
      const entry = outcomes.get(action.id);
      if (!entry) continue;
      const outcome = entry.result.outcome;
      if (outcome === 'reject') {
        await db
          .updateTable('proposed_actions')
          .set({ status: 'rejected', updated_at: now })
          .where('id', '=', action.id)
          .execute();
      } else if (outcome === 'approval_required') {
        approvalNeeded.push(action);
      } else if (outcome === 'pass') {
        passCandidates.push({ ...action, status: 'pending' });
      }
    }

    if (dataHoldEntry) {
      // Fix the data and rerun: no approval task is created and nothing proceeds.
      // Fix the data and rerun: no approval possible, nothing proceeds.
      for (const action of created) {
        const entry = outcomes.get(action.id);
        if (!entry || entry.result.outcome === 'reject') continue;
        await db
          .updateTable('proposed_actions')
          .set({ status: 'held', updated_at: now })
          .where('id', '=', action.id)
          .execute();
      }
      await holdCase(db, {
        caseRow: await mustGetCase(db, caseId),
        reason: 'data_hold',
        title: 'Invoice data needs fixing: fix the data and rerun the case',
        detail: describeFailures(dataHoldEntry[1].result),
        actionId: dataHoldEntry[0],
        now,
      });
      return buildResult(db, caseId, modelInfo);
    }

    // Approval required: hold for a human; the verifier does not run on these.
    for (const action of approvalNeeded) {
      await createReviewTask(db, {
        caseId,
        actionId: action.id,
        customerId: action.customer_id,
        invoiceId: action.invoice_id,
        title: `Approve or reject ${action.type} for invoice ${action.invoice_id}`,
        reason: 'approval_required',
        now,
      });
    }

    // ---- Verifier: one call per round covering all passed actions. ----
    if (passCandidates.length > 0) {
      const freshCase = await mustGetCase(db, caseId);
      const verifierResult = await verifyCandidates(db, {
        caseRow: freshCase,
        candidates: passCandidates,
        facts,
        now,
        model,
      });
      if (verifierResult.status === 'failed') {
        const reasonByKind: Record<typeof verifierResult.kind, ReviewTaskReason> = {
          cap: 'model_call_cap',
          model_failure: 'verifier_model_failure',
          invalid_output: 'verifier_invalid_output',
          model_config: 'model_not_configured',
        };
        const titleByKind: Record<typeof verifierResult.kind, string> = {
          cap: 'Model call cap reached: case held',
          model_failure: 'Verifier model call failed: case held',
          invalid_output: 'Verifier returned invalid output: case held',
          model_config: 'Model is not configured: case held',
        };
        await holdCase(db, {
          caseRow: await mustGetCase(db, caseId),
          reason: reasonByKind[verifierResult.kind],
          title: titleByKind[verifierResult.kind],
          detail: `${verifierResult.message}. Passed actions were not applied and nothing was committed.`,
          now,
        });
        return buildResult(db, caseId, modelInfo);
      }
      if (verifierResult.status === 'verdicts') {
        for (const verdict of verifierResult.verdicts) {
          await applyVerifierVerdict(db, {
            action: created.find((action) => action.id === verdict.actionId) ?? null,
            verdict: verdict.verdict,
            reason: verdict.reason,
            now,
          });
        }
      }
    }

    // ---- Re-proposal loop: a rejection lets analysis try again, at most twice. ----
    const roundActions = await db
      .selectFrom('proposed_actions')
      .select(['id', 'type', 'status'])
      .where('case_id', '=', caseId)
      .where('round', '=', round)
      .execute();
    const rejectedThisRound = roundActions.filter((action) => action.status === 'rejected');
    if (rejectedThisRound.length === 0) break;

    if (round === MAX_ANALYSIS_CALLS) {
      await holdCase(db, {
        caseRow: await mustGetCase(db, caseId),
        reason: 'analysis_exhausted',
        title: 'Analysis could not find a permitted action: case held for human review',
        detail: `Actions rejected in the final round: ${rejectedThisRound.map((action) => `${action.type} (${action.id})`).join(', ')}.`,
        now,
      });
      return buildResult(db, caseId, modelInfo);
    }
  }

  // ---- Settle: open (approved ready to commit) / awaiting_review / closed ----
  await settleCase(db, caseId, now);
  return buildResult(db, caseId, modelInfo);
}

export interface ApplyVerdictInput {
  action: ProposedActionsTable | null;
  verdict: VerifierVerdict;
  reason: string;
  now: string;
  /** Force a specific review-task id (used for deterministic dispatch tasks). */
  reviewTaskId?: string;
}

export async function applyVerifierVerdict(db: Db, input: ApplyVerdictInput): Promise<void> {
  const { action, verdict, reason, now } = input;
  if (!action) return;
  if (verdict === 'approved') {
    const terminal = action.type === 'no_action';
    await db
      .updateTable('proposed_actions')
      .set({
        status: terminal ? 'committed' : 'approved',
        verifier_verdict: 'approved',
        verifier_reason: reason,
        updated_at: now,
      })
      .where('id', '=', action.id)
      .execute();
    return;
  }
  if (verdict === 'rejected') {
    await db
      .updateTable('proposed_actions')
      .set({
        status: 'rejected',
        verifier_verdict: 'rejected',
        verifier_reason: reason,
        updated_at: now,
      })
      .where('id', '=', action.id)
      .execute();
    return;
  }
  // held by verifier: valid hold, approachable through a human verifier_hold grant.
  await db
    .updateTable('proposed_actions')
    .set({
      status: 'held',
      verifier_verdict: 'held',
      verifier_reason: reason,
      updated_at: now,
    })
    .where('id', '=', action.id)
    .execute();
  await createReviewTask(db, {
    caseId: action.case_id,
    actionId: action.id,
    customerId: action.customer_id,
    invoiceId: action.invoice_id,
    title: `Verifier held ${action.type} for invoice ${action.invoice_id}: decide manually`,
    reason: 'verifier_hold',
    now,
    id: input.reviewTaskId,
  });
}
