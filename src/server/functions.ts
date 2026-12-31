import { createServerFn } from '@tanstack/react-start';
import {
  commitCase,
  decideReviewTask,
  dispatchOutbox,
  getRecoverySummary,
  markInvoicePaid,
  reconcileAction,
  runScenario,
} from '../orchestrator/index.ts';
import { advanceSimDays } from '../db/clock.ts';
import { SIM_STEP_DAYS } from '../domain/scenarios.ts';
import { resetDemo } from '../db/seed.ts';
import { errorMessage } from '../tools/errors.ts';
import { toJsonValue } from '../domain/json.ts';
import { buildCaseDetail, buildCaseList } from './case-detail.ts';
import { getServerDb, usingDevPglite } from './db.server.ts';
import { DEMO_OPERATOR } from '../domain/demo.ts';
import { assertAccess } from './auth.server.ts';
import { ActionIdInput, CaseIdInput, DecideTaskInput, InvoiceIdInput, RunScenarioInput } from './contracts.ts';

/**
 * Server functions are the only entry points from the browser into the
 * database and orchestrator. Inputs are validated with Zod; domain errors are
 * returned as { ok: false, error } so the UI can show them inline.
 */

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

function fail(error: unknown): { ok: false; error: string } {
  return { ok: false, error: errorMessage(error) };
}

export const listCasesFn = createServerFn({ method: 'GET' }).handler(async () => {
  await assertAccess();
  const db = await getServerDb();
  const cases = await buildCaseList(db);
  const summary = await getRecoverySummary(db);
  return {
    cases,
    summary,
    modelMode: process.env.MODEL_MODE?.trim() || 'unset',
    usingDevPglite: usingDevPglite(),
  };
});

export const getCaseDetailFn = createServerFn({ method: 'GET' })
  .validator((input: unknown) => CaseIdInput.parse(input))
  .handler(async ({ data }) => {
    await assertAccess();
    const db = await getServerDb();
    return buildCaseDetail(db, data.caseId);
  });

export const runScenarioFn = createServerFn({ method: 'POST' })
  .validator((input: unknown) => RunScenarioInput.parse(input))
  .handler(async ({ data }) => {
    try {
      await assertAccess();
      const db = await getServerDb();
      const result = await runScenario(db, data.scenarioKey, { injectUnsafe: data.injectUnsafe });
      return { ok: true as const, data: { caseId: result.caseId, status: result.status, closeReason: result.closeReason } };
    } catch (error) {
      return fail(error);
    }
  });

export const commitCaseFn = createServerFn({ method: 'POST' })
  .validator((input: unknown) => CaseIdInput.parse(input))
  .handler(async ({ data }) => {
    try {
      await assertAccess();
      const db = await getServerDb();
      const result = await commitCase(db, data.caseId);
      return { ok: true as const, data: result };
    } catch (error) {
      return fail(error);
    }
  });

export const markInvoicePaidFn = createServerFn({ method: 'POST' })
  .validator((input: unknown) => InvoiceIdInput.parse(input))
  .handler(async ({ data }) => {
    try {
      await assertAccess();
      const db = await getServerDb();
      const result = await markInvoicePaid(db, { invoiceId: data.invoiceId });
      return { ok: true as const, data: result };
    } catch (error) {
      return fail(error);
    }
  });

export const reconcileActionFn = createServerFn({ method: 'POST' })
  .validator((input: unknown) => ActionIdInput.parse(input))
  .handler(async ({ data }) => {
    try {
      await assertAccess();
      const db = await getServerDb();
      const result = await reconcileAction(db, data.actionId);
      return {
        ok: true as const,
        data: {
          actionId: result.actionId,
          status: result.status,
          detail: result.detail,
          effect: result.effect ? toJsonValue(result.effect) : null,
        },
      };
    } catch (error) {
      return fail(error);
    }
  });

export const decideReviewTaskFn = createServerFn({ method: 'POST' })
  .validator((input: unknown) => DecideTaskInput.parse(input))
  .handler(async ({ data }) => {
    try {
      await assertAccess();
      const db = await getServerDb();
      const result = await decideReviewTask(db, {
        taskId: data.taskId,
        decision: data.decision,
        decidedBy: DEMO_OPERATOR,
        reason: data.reason,
      });
      return {
        ok: true as const,
        data: {
          taskId: result.task.id,
          actionId: result.action.id,
          actionStatus: result.action.status,
          caseStatus: result.caseStatus,
          closeReason: result.closeReason,
          verifierRan: result.verifierRan,
          heldReason: result.heldReason ?? null,
          grantId: result.grantId,
          decision: result.decision,
        },
      };
    } catch (error) {
      return fail(error);
    }
  });

export const advanceSimClockFn = createServerFn({ method: 'POST' }).handler(async () => {
  try {
    await assertAccess();
    const db = await getServerDb();
    const now = await advanceSimDays(db, SIM_STEP_DAYS);
    const dispatch = await dispatchOutbox(db, { now });
    return {
      ok: true as const,
      data: { now, days: SIM_STEP_DAYS, dispatch },
    };
  } catch (error) {
    return fail(error);
  }
});

export const resetDemoFn = createServerFn({ method: 'POST' }).handler(async () => {
  try {
    await assertAccess();
    const db = await getServerDb();
    await resetDemo(db);
    return { ok: true as const, data: { reset: true } };
  } catch (error) {
    return fail(error);
  }
});
