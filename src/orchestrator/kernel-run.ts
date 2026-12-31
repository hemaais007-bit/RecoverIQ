import { randomUUID } from 'node:crypto';
import type { Db, PolicyTrigger, ProposedActionsTable } from '../db/schema.ts';
import {
  evaluateAction,
  type PolicyContext,
  type PolicyKernelResult,
} from '../domain/policy/kernel.ts';
import { appendTrace, startTimer } from './tracing.ts';
import { loadPolicyContext, mapPolicyAction } from './policy-context.ts';

export interface KernelRunOutput {
  result: PolicyKernelResult;
  policyDecisionId: string;
  durationMs: number;
}

export function describeFailures(result: PolicyKernelResult): string {
  if (result.outcome === 'pass') return 'All policy rules passed';
  return result.failures.map((failure) => `${failure.code}: ${failure.message}`).join(' | ');
}

/**
 * Evaluate the deterministic policy kernel for one action, persist the full
 * check list and append a trace step. Runs inside whatever executor it is
 * given (plain db or transaction).
 */
export async function runKernelForAction(
  db: Db,
  input: {
    action: ProposedActionsTable;
    trigger: PolicyTrigger;
    now: string;
    context?: PolicyContext;
  },
): Promise<KernelRunOutput> {
  const { action, trigger, now } = input;
  const context =
    input.context ??
    (await loadPolicyContext(db, {
      customerId: action.customer_id,
      invoiceId: action.invoice_id,
      now,
    }));

  const timer = startTimer();
  const result = evaluateAction({ action: mapPolicyAction(action), context });
  const durationMs = timer();

  const policyDecisionId = `pd_${randomUUID()}`;
  await db
    .insertInto('policy_decisions')
    .values({
      id: policyDecisionId,
      case_id: action.case_id,
      action_id: action.id,
      trigger,
      outcome: result.outcome,
      checks: result.checks,
      failures: result.failures,
      satisfied_approval_id: result.satisfiedApprovalId,
      cancel_pending_actions: result.cancelPendingActions,
      checked_at: now,
    })
    .execute();

  await appendTrace(db, {
    caseId: action.case_id,
    step: 'kernel',
    actor: 'kernel',
    input: {
      actionId: action.id,
      type: action.type,
      terms: action.terms,
      trigger,
    },
    output: {
      outcome: result.outcome,
      checks: result.checks,
      failures: result.failures,
      satisfiedApprovalId: result.satisfiedApprovalId,
      cancelPendingActions: result.cancelPendingActions,
    },
    decision: result.outcome,
    reason: describeFailures(result),
    durationMs,
    now,
  });

  return { result, policyDecisionId, durationMs };
}
