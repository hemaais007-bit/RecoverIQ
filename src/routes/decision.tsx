import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import {
  ArrowRight,
  BadgeCheck,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock3,
  CreditCard,
  FileSearch,
  LockKeyhole,
  Scale,
  ShieldCheck,
  Sparkles,
  UserCheck,
  type LucideIcon,
} from 'lucide-react';
import { getCaseWorkspaceFn } from '../server/workspace-functions.ts';
import type { CaseDetailModel } from '../server/case-detail.ts';
import { isApprovalTaskReason } from '../domain/types.ts';
import {
  actionTypeLabel,
  closeReasonLabel,
  outcomeLabel,
  scenarioLabel,
  statusLabel,
  termsSummary,
} from '../domain/labels.ts';
import { formatPaise } from '../domain/money.ts';
import { formatDateTime, humanize } from '../lib/format.ts';
import { EmptyState, ErrorNotice, PageHeader, Pill, SectionCard, StatusPill } from '../components/ui.tsx';

export const Route = createFileRoute('/decision')({
  validateSearch: (search: Record<string, unknown>): { case?: string } => ({
    case: typeof search.case === 'string' && search.case.trim() ? search.case.trim() : undefined,
  }),
  loaderDeps: ({ search }) => ({ caseId: search.case }),
  loader: async ({ deps }) => getCaseWorkspaceFn({ data: deps.caseId ? { caseId: deps.caseId } : {} }),
  pendingComponent: DecisionPending,
  errorComponent: DecisionError,
  component: DecisionPage,
});

type NextStep = {
  title: string;
  detail: string;
  tone: 'primary' | 'warning' | 'danger' | 'success';
};

function eligibility(latestKernel: CaseDetailModel['kernelDecisions'][number] | undefined): {
  label: string;
  detail: string;
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  icon: LucideIcon;
} {
  if (!latestKernel) {
    return {
      label: 'Not evaluated',
      detail: 'No deterministic policy evaluation is stored for this case yet.',
      tone: 'neutral',
      icon: CircleDashed,
    };
  }
  switch (latestKernel.outcome) {
    case 'pass':
      return {
        label: 'Eligible to proceed',
        detail: 'The policy kernel passed this action. Execution still needs safe commit and dispatch.',
        tone: 'success',
        icon: CircleCheck,
      };
    case 'approval_required':
      return {
        label: 'Needs human approval',
        detail: 'Policy allows the action only after a scoped human approval grant is recorded.',
        tone: 'warning',
        icon: Clock3,
      };
    case 'reject':
      return {
        label: 'Blocked by policy',
        detail: 'The deterministic policy kernel rejected this action. Human approval cannot override a policy rejection.',
        tone: 'danger',
        icon: CircleX,
      };
    case 'data_hold':
      return {
        label: 'Held for missing data',
        detail: 'Policy stopped the flow until the missing or failed data is fixed and the case is rerun.',
        tone: 'danger',
        icon: CircleAlert,
      };
    default:
      return {
        label: outcomeLabel(latestKernel.outcome),
        detail: 'Read the rule-level policy checks below.',
        tone: 'neutral',
        icon: CircleAlert,
      };
  }
}

function deriveNextSteps(detail: CaseDetailModel): NextStep[] {
  const caseInfo = detail.case;
  const steps: NextStep[] = [];
  const openApprovalTasks = detail.reviewTasks.filter(
    (task) => task.status === 'open' && task.actionId !== null && isApprovalTaskReason(task.reason),
  );
  const blockingTasks = detail.reviewTasks.filter((task) => task.status === 'open' && task.reason !== 'agent_recommended_review');
  const outbox = detail.actions.map((action) => action.outbox).filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const needsRecon = detail.actions.some((action) => action.canReconcile) || outbox.some((entry) => entry.status === 'needs_reconciliation');
  const queuedRetry = outbox.some((entry) => entry.status === 'pending');
  const latestKernel = detail.kernelDecisions[detail.kernelDecisions.length - 1];

  if (caseInfo.status === 'closed') {
    steps.push({
      title: `Case closed — ${closeReasonLabel(caseInfo.closeReason)}`,
      detail: caseInfo.closeReasonDescription,
      tone: caseInfo.closeReason === 'recovered' ? 'success' : 'primary',
    });
    return steps;
  }

  if (caseInfo.status === 'held') {
    steps.push({
      title: 'Resolve the hold before anything can proceed',
      detail:
        blockingTasks.length > 0
          ? `${blockingTasks.length} blocking task(s) must be resolved. Open the case detail to see the exact hold reason.`
          : 'The pipeline stopped with a hold. Check the case timeline for the reason.',
      tone: 'danger',
    });
    steps.push({
      title: 'Do not approve around a hold',
      detail: 'Approval grants can satisfy only approval_required or verifier_hold tasks. A data or research hold is not decidable by a human grant.',
      tone: 'warning',
    });
  } else if (caseInfo.status === 'awaiting_review' || openApprovalTasks.length > 0) {
    steps.push({
      title: 'Human review is required',
      detail: `${openApprovalTasks.length || 1} approval task(s) are waiting. Open Approvals to confirm approve or reject.`,
      tone: 'warning',
    });
    steps.push({
      title: 'After the decision, the kernel checks again',
      detail: 'An approval grant records the decision. The policy kernel rechecks, the verifier runs, and nothing executes until safe commit.',
      tone: 'primary',
    });
  } else if (detail.capabilities.canCommit) {
    steps.push({
      title: 'Approved actions are waiting to commit',
      detail: 'Nothing has been sent or charged. Open the case detail and press “Commit approved actions” to run safe commit and the dispatcher.',
      tone: 'primary',
    });
  } else if (needsRecon) {
    steps.push({
      title: 'Reconcile the uncertain action result',
      detail: 'Open the case detail and reconcile the action before trusting any execution result.',
      tone: 'warning',
    });
  } else if (queuedRetry) {
    steps.push({
      title: 'Advance the simulated clock',
      detail: 'A retry is in the outbox but not due yet. Open the case detail and press “Advance 3 days” to run due dispatches.',
      tone: 'primary',
    });
  } else if (latestKernel?.outcome === 'reject') {
    steps.push({
      title: 'Policy rejected the latest action',
      detail: 'Review the failure reasons below. Fix the evidence or choose another permitted action by rerunning the case.',
      tone: 'danger',
    });
  } else if (detail.actions.length === 0) {
    steps.push({
      title: 'No recommendation or execution stored',
      detail: 'This case has no proposed action. Run a scenario or rerun the case from the case detail before expecting execution.',
      tone: 'warning',
    });
  } else {
    steps.push({
      title: 'Case remains open',
      detail: 'Review the stored actions, policy checks and review tasks on the case detail for the next allowed step.',
      tone: 'primary',
    });
  }
  return steps;
}

function checkIcon(outcome: string): { Icon: LucideIcon; className: string } {
  switch (outcome) {
    case 'pass':
      return { Icon: CircleCheck, className: 'text-[var(--success)]' };
    case 'approval_required':
      return { Icon: Clock3, className: 'text-[var(--warning)]' };
    case 'fail':
    case 'reject':
    case 'data_hold':
      return { Icon: CircleX, className: 'text-[var(--critical)]' };
    default:
      return { Icon: CircleDashed, className: 'text-[var(--subtle)]' };
  }
}

function DecisionPage() {
  const data = Route.useLoaderData();
  const navigate = useNavigate();
  const detail = data.detail;

  if (data.caseNotFound) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Decision Center"
          title="Decision Center"
          description="Review the stored recommendation and deterministic policy decision for a case."
        />
        <div className="panel p-5">
          <EmptyState
            icon={Scale}
            title="Case not found"
            description={`No stored case matches "${data.requestedCaseId ?? ''}". It may not exist or may have been removed by a demo reset.`}
            action={
              <Link to="/decision" className="btn btn-primary btn-sm">
                Open the latest case
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="space-y-5">
        <PageHeader eyebrow="Decision Center" title="Decision Center" description="Review the stored recommendation and deterministic policy decision for a case." />
        <div className="panel p-5">
          <EmptyState
            icon={Scale}
            title="No case to review"
            description="Run a demo scenario from the Overview dashboard. The Decision Center will then show the stored recommendation and policy result."
            action={
              <Link to="/" className="btn btn-primary btn-sm">
                Open scenario launcher
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  const latestAction = detail.actions.length > 0 ? detail.actions[detail.actions.length - 1] : undefined;
  const latestKernel = detail.kernelDecisions.length > 0 ? detail.kernelDecisions[detail.kernelDecisions.length - 1] : undefined;
  const elig = eligibility(latestKernel);
  const EligIcon = elig.icon;
  const nextSteps = deriveNextSteps(detail);
  const facts = detail.dossier?.facts ?? [];
  const openApprovalTasks = detail.reviewTasks.filter((task) => task.status === 'open' && task.actionId !== null && isApprovalTaskReason(task.reason));
  const outboxEntries = detail.actions.map((action) => ({ action, outbox: action.outbox })).filter((entry) => entry.outbox !== null);
  const effects = detail.actions.filter((action) => action.effect !== null);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Decision Center"
        title="Decision Center"
        description="Understand the stored recommendation, the deterministic policy decision, the evidence behind it and what can happen next."
        actions={
          <>
            <label htmlFor="decision-case-select" className="sr-only">
              Select a case
            </label>
            <select
              id="decision-case-select"
              className="select max-w-[280px]"
              value={detail.case.id}
              onChange={(event) => {
                void navigate({ to: '/decision', search: { case: event.target.value } });
              }}
            >
              {data.cases.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.customerName} · {statusLabel(item.status)} · {formatPaise(item.amountPaise)}
                </option>
              ))}
            </select>
            <Link to="/cases/$caseId" params={{ caseId: detail.case.id }} className="btn btn-primary btn-sm">
              Open full case <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </>
        }
      />

      <section className="panel flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-5 sm:p-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusPill status={detail.case.status} />
            {detail.case.closeReason && <Pill tone="neutral">{closeReasonLabel(detail.case.closeReason)}</Pill>}
            <Pill tone="neutral">{scenarioLabel(detail.case.scenarioKey)}</Pill>
            <Pill tone={detail.case.modelBadge === 'mock' ? 'warning' : detail.case.modelBadge === 'grok' ? 'violet' : 'neutral'}>{detail.case.modelBadgeText}</Pill>
            {detail.case.injectedUnsafe && <Pill tone="danger">Unsafe injection (demo)</Pill>}
          </div>
          <h2 className="mt-2 truncate text-base font-semibold tracking-tight text-[var(--text)]">
            {detail.customer.name} <span className="font-normal text-[var(--subtle)]">·</span>{' '}
            <span className="font-mono text-xs font-medium text-[var(--muted)]">{detail.case.id}</span>
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
            {detail.invoice.description} · {detail.invoice.id} · {formatPaise(detail.invoice.amountPaise)} · Simulated clock {formatDateTime(detail.simNow)}
          </p>
        </div>
        <div className="flex shrink-0 flex-col gap-1 text-left sm:text-right">
          <p className="label-caps">Authority split</p>
          <p className="text-[11px] leading-relaxed text-[var(--muted)]">
            <span className="font-semibold text-[var(--violet)]">AI recommends.</span>{' '}
            <span className="font-semibold text-[var(--primary)]">Policy decides.</span>
          </p>
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        {/* AI recommendation */}
        <section className="panel overflow-hidden">
          <div className="flex flex-col gap-2 border-b border-[var(--border)] bg-gradient-to-r from-[var(--violet-soft)] to-transparent px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--violet-soft)] text-[var(--violet)]">
                <Sparkles className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text)]">AI Recommendation</h2>
                <p className="text-[10.5px] text-[var(--muted)]">Advisory only. A recommendation is never authorization.</p>
              </div>
            </div>
            <Pill tone="violet">Not authorization</Pill>
          </div>
          <div className="p-4 sm:p-5">
            {!latestAction ? (
              <EmptyState
                icon={Sparkles}
                title="No recommendation stored"
                description="This case has no proposed action. A hold or failed research step can leave no recommendation."
                compact
              />
            ) : (
              <div className="space-y-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">Recommended recovery action</p>
                    <p className="mt-1 text-lg font-semibold tracking-tight text-[var(--text)]">{actionTypeLabel(latestAction.type)}</p>
                    <p className="mt-0.5 text-xs text-[var(--muted)]">{termsSummary(latestAction.terms)}</p>
                  </div>
                  <div className="text-right">
                    <span className="pill pill-violet">{latestAction.sourceLabel}</span>
                    <p className="mt-1 text-[10.5px] text-[var(--muted)]">Round {latestAction.round} · <span className="font-mono">{latestAction.id}</span></p>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[var(--text)]">Confidence indicator</span>
                    <Pill tone="neutral">Not recorded</Pill>
                  </div>
                  <div className="mt-2 flex gap-1.5" aria-hidden="true">
                    {[0, 1, 2, 3, 4].map((index) => (
                      <span key={index} className="h-1.5 flex-1 rounded-full bg-[var(--border-strong)] opacity-60" />
                    ))}
                  </div>
                  <p className="mt-2 text-[10.5px] leading-relaxed text-[var(--muted)]">
                    The stored model output has no confidence score field. RecoverIQ does not invent one. Use the verifier
                    verdict and cited evidence as the auditable signals.
                  </p>
                </div>

                <div>
                  <p className="label-caps">Model reason</p>
                  <p className="mt-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3 text-xs leading-relaxed text-[var(--text)]">
                    {latestAction.reason ?? 'No reason text is stored for this action.'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="label-caps mr-1">Evidence</span>
                  {latestAction.evidenceIds.length > 0 ? (
                    latestAction.evidenceIds.map((evidenceId) => (
                      <Pill key={evidenceId} tone="cyan">
                        {evidenceId}
                      </Pill>
                    ))
                  ) : (
                    <span className="text-[11px] text-[var(--subtle)]">No evidence cited</span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-3)] px-3 py-2.5">
                  <BadgeCheck className="h-4 w-4 shrink-0 text-[var(--primary)]" aria-hidden="true" />
                  <span className="text-[11px] font-semibold text-[var(--text)]">Verifier:</span>
                  {latestAction.verifierVerdict ? (
                    <>
                      <Pill tone={latestAction.verifierVerdict === 'approved' ? 'success' : latestAction.verifierVerdict === 'rejected' ? 'danger' : 'warning'}>
                        {humanize(latestAction.verifierVerdict)}
                      </Pill>
                      <span className="min-w-0 text-[11px] leading-relaxed text-[var(--muted)]">{latestAction.verifierReason ?? 'No verifier reason stored.'}</span>
                    </>
                  ) : (
                    <span className="text-[11px] text-[var(--muted)]">Not run</span>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Policy evaluation */}
        <section className="panel overflow-hidden">
          <div className="flex flex-col gap-2 border-b border-[var(--border)] bg-gradient-to-r from-[var(--primary-soft)] to-transparent px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--primary-soft)] text-[var(--primary)]">
                <Scale className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text)]">Policy Evaluation</h2>
                <p className="text-[10.5px] text-[var(--muted)]">Deterministic nine-rule kernel. This result is authoritative.</p>
              </div>
            </div>
            <Pill tone="primary">Deterministic decision</Pill>
          </div>
          <div className="p-4 sm:p-5">
            {!latestKernel ? (
              <EmptyState
                icon={Scale}
                title="No policy evaluation stored"
                description="The kernel has not evaluated an action for this case yet. The case may be held before policy evaluation."
                compact
              />
            ) : (
              <div className="space-y-3.5">
                <div
                  className={`flex items-start gap-3 rounded-xl border p-3.5 ${
                    elig.tone === 'success'
                      ? 'border-[color-mix(in_srgb,var(--success)_28%,transparent)] bg-[var(--success-soft)]'
                      : elig.tone === 'warning'
                        ? 'border-[color-mix(in_srgb,var(--warning)_30%,transparent)] bg-[var(--warning-soft)]'
                        : elig.tone === 'danger'
                          ? 'border-[color-mix(in_srgb,var(--critical)_28%,transparent)] bg-[var(--critical-soft)]'
                          : 'border-[var(--border)] bg-[var(--surface-3)]'
                  }`}
                >
                  <EligIcon
                    className={`mt-0.5 h-5 w-5 shrink-0 ${
                      elig.tone === 'success'
                        ? 'text-[var(--success)]'
                        : elig.tone === 'warning'
                          ? 'text-[var(--warning)]'
                          : elig.tone === 'danger'
                            ? 'text-[var(--critical)]'
                            : 'text-[var(--muted)]'
                    }`}
                    aria-hidden="true"
                  />
                  <div>
                    <p className="text-sm font-semibold text-[var(--text)]">{elig.label}</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">{elig.detail}</p>
                  </div>
                </div>

                <dl className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-3)] p-2.5">
                    <dt className="text-[var(--muted)]">Outcome</dt>
                    <dd className="mt-1 font-medium text-[var(--text)]">{outcomeLabel(latestKernel.outcome)}</dd>
                  </div>
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-3)] p-2.5">
                    <dt className="text-[var(--muted)]">Trigger</dt>
                    <dd className="mt-1 font-medium text-[var(--text)]">{humanize(latestKernel.trigger)}</dd>
                  </div>
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-3)] p-2.5">
                    <dt className="text-[var(--muted)]">Evaluations</dt>
                    <dd className="mt-1 font-medium text-[var(--text)]">{detail.kernelDecisions.length}</dd>
                  </div>
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-3)] p-2.5">
                    <dt className="text-[var(--muted)]">Checked</dt>
                    <dd className="mt-1 font-mono text-[10px] text-[var(--text)]">{formatDateTime(latestKernel.checkedAt)}</dd>
                  </div>
                </dl>

                {latestKernel.failures.length > 0 && (
                  <div className="space-y-1.5 rounded-xl border border-[color-mix(in_srgb,var(--critical)_25%,transparent)] bg-[var(--critical-soft)] p-3">
                    <p className="text-[11px] font-semibold text-[var(--critical)]">Rejection / approval reasons</p>
                    <ul className="space-y-1.5">
                      {latestKernel.failures.map((failure) => (
                        <li key={failure.code} className="text-[11px] leading-relaxed text-[var(--text)]">
                          <span className="font-mono font-semibold text-[var(--critical)]">{failure.code}</span> — {failure.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {latestKernel.satisfiedApprovalId && (
                  <p className="rounded-lg border border-[color-mix(in_srgb,var(--success)_25%,transparent)] bg-[var(--success-soft)] px-3 py-2 text-[11px] text-[var(--success)]">
                    Requirement satisfied by approval grant <span className="font-mono">{latestKernel.satisfiedApprovalId}</span>.
                  </p>
                )}

                <div>
                  <div className="flex items-center justify-between gap-2">
                    <p className="label-caps">Rule-by-rule checks</p>
                    <Pill tone="neutral">{latestKernel.checks.length} rules</Pill>
                  </div>
                  <ul className="scroll-thin mt-2 max-h-[260px] space-y-1.5 overflow-y-auto pr-1">
                    {latestKernel.checks.map((check) => {
                      const { Icon, className } = checkIcon(check.outcome);
                      return (
                        <li key={check.rule} className="flex gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-3)] px-2.5 py-2">
                          <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${className}`} aria-hidden="true" />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-[10px] text-[var(--muted)]">R{check.rule}</span>
                              <span className="text-[11px] font-medium text-[var(--text)]">{check.name}</span>
                              <span className="ml-auto text-[10px] text-[var(--muted)]">{outcomeLabel(check.outcome)}</span>
                            </div>
                            <p className="mt-0.5 text-[10.5px] leading-relaxed text-[var(--muted)]">{check.detail || 'No detail recorded.'}</p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <SectionCard title="Supporting evidence" subtitle="Facts collected by deterministic read tools before any model call.">
          {facts.length === 0 ? (
            <EmptyState icon={FileSearch} title="No evidence dossier" description="Research did not complete for this case, so no evidence facts are stored." compact />
          ) : (
            <>
              <p className="mb-2 text-[10.5px] text-[var(--muted)]">
                Dossier <span className="font-mono">{detail.dossier?.id}</span> · captured {formatDateTime(detail.dossier?.createdAt)}
              </p>
              <ul className="scroll-thin max-h-[290px] space-y-2 overflow-y-auto pr-1">
                {facts.map((fact) => (
                  <li key={fact.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3">
                    <div className="flex items-center gap-2">
                      <Pill tone="cyan">{fact.id}</Pill>
                      <span className="text-[10px] uppercase tracking-[0.07em] text-[var(--muted)]">{humanize(fact.kind)}</span>
                    </div>
                    <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text)]">{fact.statement}</p>
                  </li>
                ))}
              </ul>
            </>
          )}
        </SectionCard>

        <SectionCard
          title="Customer payment history"
          subtitle="Actual payment attempts stored for this invoice."
          action={<Pill tone="neutral">{detail.payments.length} attempt(s)</Pill>}
        >
          {detail.payments.length === 0 ? (
            <EmptyState icon={CreditCard} title="No payment attempts" description="No payment record exists for this invoice." compact />
          ) : (
            <ul className="space-y-2">
              {detail.payments.map((payment) => (
                <li key={payment.id} className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Pill tone={payment.status === 'succeeded' ? 'success' : payment.status === 'failed' ? 'danger' : 'warning'}>
                        {payment.status === 'succeeded' ? 'Succeeded' : payment.status === 'failed' ? 'Failed' : humanize(payment.status)}
                      </Pill>
                      <span className="text-[10.5px] text-[var(--muted)]">{humanize(payment.source)}</span>
                    </div>
                    {payment.failureCode && (
                      <p className="mt-1 text-[10.5px] text-[var(--critical)]">
                        <span className="font-mono">{payment.failureCode}</span>
                        {payment.failureMessage ? ` — ${payment.failureMessage}` : ''}
                      </p>
                    )}
                    <p className="mt-1 font-mono text-[9.5px] text-[var(--muted)]">{payment.id} · {formatDateTime(payment.attemptedAt)}</p>
                  </div>
                  <span className="shrink-0 text-xs font-semibold text-[var(--text)]">{formatPaise(payment.amountPaise)}</span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard title="Next steps" subtitle="Derived from the stored case state, not an AI instruction." action={<Pill tone="primary">Current state</Pill>}>
          <ol className="space-y-2.5">
            {nextSteps.map((step, index) => (
              <li key={step.title} className="flex gap-2.5">
                <span
                  className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                    step.tone === 'danger'
                      ? 'bg-[var(--critical-soft)] text-[var(--critical)]'
                      : step.tone === 'warning'
                        ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                        : step.tone === 'success'
                          ? 'bg-[var(--success-soft)] text-[var(--success)]'
                          : 'bg-[var(--primary-soft)] text-[var(--primary)]'
                  }`}
                >
                  {index + 1}
                </span>
                <div>
                  <p className="text-xs font-semibold text-[var(--text)]">{step.title}</p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">{step.detail}</p>
                </div>
              </li>
            ))}
          </ol>
          <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--border)] pt-3">
            {openApprovalTasks.length > 0 && (
              <Link to="/approvals" className="btn btn-primary btn-sm">
                <UserCheck className="h-3.5 w-3.5" aria-hidden="true" /> Open approvals
              </Link>
            )}
            <Link to="/cases/$caseId" params={{ caseId: detail.case.id }} className="btn btn-secondary btn-sm">
              <LockKeyhole className="h-3.5 w-3.5" aria-hidden="true" /> Full case &amp; actions
            </Link>
            <Link to="/agent" search={{ case: detail.case.id }} className="btn btn-secondary btn-sm">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> AI workspace
            </Link>
          </div>
        </SectionCard>
      </div>

      <SectionCard
        title="Execution status"
        subtitle="What was proposed, committed and executed. A dispatched action is not marked successful until reconciliation."
        action={<Pill tone={effects.length > 0 ? 'success' : 'neutral'}>{effects.length} stored adapter effect(s)</Pill>}
      >
        {detail.actions.length === 0 ? (
          <EmptyState icon={LockKeyhole} title="Nothing proposed or executed" description="No action exists for this case, so nothing could be committed or dispatched." compact />
        ) : (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-4">
              {[
                ['Proposed actions', detail.actions.length],
                ['Committed to outbox', outboxEntries.length],
                ['Dispatched', outboxEntries.filter((entry) => entry.outbox?.status === 'dispatched').length],
                ['Needs reconciliation', outboxEntries.filter((entry) => entry.outbox?.status === 'needs_reconciliation').length],
              ].map(([label, value]) => (
                <div key={String(label)} className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3">
                  <p className="text-[10px] uppercase tracking-[0.07em] text-[var(--muted)]">{label}</p>
                  <p className="mt-1 text-xl font-semibold text-[var(--text)]">{value}</p>
                </div>
              ))}
            </div>
            {detail.capabilities.commitBlockedReason && !detail.capabilities.canCommit && (
              <p className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] px-3 py-2 text-[11px] text-[var(--muted)]">
                {detail.capabilities.commitBlockedReason}
              </p>
            )}
            <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
              <table className="w-full min-w-[720px] text-left">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--surface-3)] text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">
                    <th className="px-3 py-2.5">Action</th>
                    <th className="px-3 py-2.5">Terms</th>
                    <th className="px-3 py-2.5">Action status</th>
                    <th className="px-3 py-2.5">Outbox</th>
                    <th className="px-3 py-2.5">Adapter effect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {detail.actions.map((action) => (
                    <tr key={action.id} className="hover-row">
                      <td className="px-3 py-3 align-top">
                        <p className="text-xs font-semibold text-[var(--text)]">{actionTypeLabel(action.type)}</p>
                        <p className="mt-0.5 font-mono text-[9.5px] text-[var(--muted)]">{action.id}</p>
                      </td>
                      <td className="px-3 py-3 align-top text-[11px] text-[var(--muted)]">{termsSummary(action.terms)}</td>
                      <td className="whitespace-nowrap px-3 py-3 align-top">
                        <StatusPill status={action.status} />
                      </td>
                      <td className="px-3 py-3 align-top">
                        {action.outbox ? (
                          <>
                            <StatusPill status={action.outbox.status} />
                            <p className="mt-1 text-[10px] text-[var(--muted)]">Attempts: {action.outbox.attempts}{action.outbox.lastError ? ` · ${action.outbox.lastError}` : ''}</p>
                          </>
                        ) : (
                          <span className="text-[11px] text-[var(--subtle)]">Not committed</span>
                        )}
                      </td>
                      <td className="px-3 py-3 align-top">
                        {action.effect ? (
                          <>
                            <Pill tone="success">Recorded</Pill>
                            <p className="mt-1 font-mono text-[9.5px] text-[var(--muted)]">{formatDateTime(action.effect.createdAt)}</p>
                          </>
                        ) : (
                          <span className="text-[11px] text-[var(--subtle)]">No effect</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[10.5px] leading-relaxed text-[var(--muted)]">
              <ShieldCheck className="mr-1 inline h-3 w-3" aria-hidden="true" />
              Human approval cannot override mandatory fraud or policy restrictions. Safe commit and dispatch run only
              after the kernel passes the action and any required approval grant exists.
            </p>
          </div>
        )}
      </SectionCard>
    </div>
  );
}

function DecisionPending() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading Decision Center">
      <div className="shimmer h-10 w-64 rounded-xl" />
      <div className="shimmer h-24 rounded-2xl" />
      <div className="grid gap-4 xl:grid-cols-2">
        <div className="shimmer h-[420px] rounded-2xl" />
        <div className="shimmer h-[420px] rounded-2xl" />
      </div>
    </div>
  );
}

function DecisionError({ error }: { error: unknown }) {
  return (
    <div className="panel mx-auto max-w-xl p-6">
      <p className="label-caps text-[var(--critical)]">Failed to load Decision Center</p>
      <h1 className="mt-2 text-lg font-semibold text-[var(--text)]">The decision data could not be loaded</h1>
      <div className="mt-3">
        <ErrorNotice>{error instanceof Error ? error.message : String(error)}</ErrorNotice>
      </div>
    </div>
  );
}
