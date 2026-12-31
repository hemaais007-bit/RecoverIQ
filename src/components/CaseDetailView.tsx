import { useState, type ReactNode } from 'react';
import { Link, useRouter } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { decideReviewTaskFn } from '../server/functions.ts';
import type {
  ActionLedgerRow,
  CaseDetailModel,
  KernelDecisionModel,
  TraceModel,
} from '../server/case-detail.ts';
import { formatPaise } from '../domain/money.ts';
import {
  actionTypeLabel,
  closeReasonLabel,
  messageTypeLabel,
  scenarioLabel,
  statusLabel,
  termsSummary,
} from '../domain/labels.ts';
import {
  Badge,
  CloseReasonBadge,
  ModelBadgeView,
  OutcomeBadge,
  SourceBadge,
  StatusBadge,
  statusTone,
} from './Badges.tsx';
import { JsonBlock } from './JsonBlock.tsx';
import { CaseActions } from './CaseActions.tsx';

function Section({
  title,
  subtitle,
  right,
  children,
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card p-4 sm:p-5">
      <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-zinc-100">{title}</h2>
          {subtitle && <p className="mt-0.5 max-w-3xl text-xs leading-relaxed text-zinc-500">{subtitle}</p>}
        </div>
        {right && <div className="shrink-0">{right}</div>}
      </div>
      {children}
    </section>
  );
}

function EmptyState({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed border-zinc-800 px-3 py-4 text-center text-xs text-zinc-500">
      {children}
    </p>
  );
}

function Th({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <th
      scope="col"
      className={`whitespace-nowrap px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wider text-zinc-500 ${className}`}
    >
      {children}
    </th>
  );
}

function Td({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <td className={`px-3 py-2.5 align-top text-xs leading-relaxed text-zinc-300 ${className}`}>{children}</td>;
}

function ThWrap({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`overflow-x-auto rounded-lg border border-zinc-800 ${className}`}>{children}</div>;
}

function Mono({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <span className={`font-mono text-[11px] text-zinc-400 ${className}`}>{children}</span>;
}

const STEP_LABELS: Record<string, string> = {
  research: 'Research',
  analysis: 'Analysis',
  injection: 'Injection (demo)',
  execution: 'Execution',
  verification_reread: 'Verifier reread',
  verification_verdict: 'Verifier verdict',
  kernel: 'Policy kernel',
  safe_commit: 'Safe commit',
  dispatch: 'Dispatch',
  reconcile: 'Reconcile',
  human_decision: 'Human decision',
  case_closed: 'Case closed',
  seed: 'Seed',
};

const ACTOR_LABELS: Record<string, string> = {
  code: 'Code',
  grok: 'Grok',
  kernel: 'Kernel',
  verifier: 'Verifier',
  human: 'Human',
  dispatcher: 'Dispatcher',
  mock: 'Mock model',
  seed: 'Seed',
};

function stepLabel(step: string): string {
  return STEP_LABELS[step] ?? step.replaceAll('_', ' ');
}

function actorLabel(actor: string): string {
  return ACTOR_LABELS[actor] ?? actor.replaceAll('_', ' ');
}

function actorTone(actor: string): 'neutral' | 'green' | 'amber' | 'red' | 'sky' | 'violet' {
  switch (actor) {
    case 'kernel':
    case 'dispatcher':
      return 'sky';
    case 'verifier':
    case 'grok':
      return 'violet';
    case 'mock':
      return 'amber';
    case 'human':
      return 'green';
    default:
      return 'neutral';
  }
}

function paymentSourceLabel(source: string): string {
  switch (source) {
    case 'retry':
      return 'Recovery retry';
    case 'external':
      return 'External payment';
    case 'initial_attempt':
      return 'Initial attempt';
    default:
      return source.replaceAll('_', ' ');
  }
}

function paymentSourceTone(source: string): 'neutral' | 'green' | 'amber' | 'red' | 'sky' | 'violet' {
  switch (source) {
    case 'retry':
      return 'green';
    case 'external':
      return 'sky';
    default:
      return 'neutral';
  }
}

const TRIGGER_LABELS: Record<string, string> = {
  initial: 'Initial evaluation',
  recheck: 'Recheck',
  approval: 'Approval granted',
  verifier_hold_approval: 'Verifier hold',
  commit: 'Safe commit',
  dispatch: 'Dispatch',
  reconcile: 'Reconcile',
};

function triggerLabel(trigger: string): string {
  return TRIGGER_LABELS[trigger] ?? trigger.replaceAll('_', ' ');
}

export function CaseDetailView({ detail }: { detail: CaseDetailModel }) {
  const { case: caseInfo, invoice, classification, capabilities } = detail;
  const isClosed = caseInfo.status === 'closed';
  const openTasks = detail.reviewTasks.filter((task) => task.status === 'open');
  const blockingTasks = openTasks.filter((task) => task.reason !== 'agent_recommended_review');
  const held = caseInfo.status === 'held';
  const awaitingReview = caseInfo.status === 'awaiting_review';

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <Link to="/" className="text-xs text-zinc-500 transition-colors hover:text-zinc-200">
            ← All cases
          </Link>
          <h1 className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-2xl font-semibold tracking-tight text-zinc-50">
            <span>Case</span>
            <span className="break-all font-mono text-lg font-medium text-zinc-300">{caseInfo.id}</span>
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <StatusBadge status={caseInfo.status} />
            {isClosed && <CloseReasonBadge reason={caseInfo.closeReason} />}
            <ModelBadgeView badge={caseInfo.modelBadge} text={caseInfo.modelBadgeText} />
            {caseInfo.injectedUnsafe && <Badge tone="red">Unsafe injection was on (demo)</Badge>}
            <Badge tone="neutral">{scenarioLabel(caseInfo.scenarioKey)}</Badge>
          </div>
          <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-500">
            <div className="flex gap-1">
              <dt>Created</dt>
              <dd className="font-mono text-zinc-400">{caseInfo.createdAt}</dd>
            </div>
            <div className="flex gap-1">
              <dt>Updated</dt>
              <dd className="font-mono text-zinc-400">{caseInfo.updatedAt}</dd>
            </div>
            {caseInfo.closedAt && (
              <div className="flex gap-1">
                <dt>Closed</dt>
                <dd className="font-mono text-zinc-400">{caseInfo.closedAt}</dd>
              </div>
            )}
            <div className="flex gap-1">
              <dt>Simulated now</dt>
              <dd className="font-mono text-zinc-400">{detail.simNow}</dd>
            </div>
            <div className="flex gap-1">
              <dt>Model calls</dt>
              <dd className="font-mono text-zinc-400">
                {caseInfo.analysisCalls} analysis · {caseInfo.verificationCalls} verification
              </dd>
            </div>
          </dl>
        </div>

        <CaseActions
          caseId={caseInfo.id}
          invoiceId={invoice.id}
          canCommit={capabilities.canCommit}
          commitBlockedReason={capabilities.commitBlockedReason}
          canMarkPaid={capabilities.canMarkPaid}
          canAdvanceClock={!isClosed}
          reconcileTargets={detail.actions
            .filter((action) => action.canReconcile)
            .map((action) => ({ id: action.id, label: `${actionTypeLabel(action.type)} (${action.id})` }))}
        />
      </div>

      {isClosed && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs leading-relaxed ${
            caseInfo.closeReason === 'recovered'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-100'
              : caseInfo.closeReason === 'externally_recovered'
                ? 'border-sky-500/30 bg-sky-500/10 text-sky-100'
                : caseInfo.closeReason === 'not_recovered'
                  ? 'border-rose-500/30 bg-rose-500/10 text-rose-100'
                  : 'border-zinc-700 bg-zinc-800/50 text-zinc-200'
          }`}
        >
          <span className="font-semibold">Case closed — {closeReasonLabel(caseInfo.closeReason)}.</span>{' '}
          {caseInfo.closeReasonDescription}
        </div>
      )}

      {!isClosed && held && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs leading-relaxed text-amber-100">
          <span className="font-semibold">Case held.</span> The pipeline stopped before approving actions.
          Check the agent timeline for the hold reason and the review tasks for anything waiting on a human.
        </div>
      )}

      {!isClosed && awaitingReview && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs leading-relaxed text-amber-100">
          <span className="font-semibold">Awaiting human review.</span>{' '}
          {blockingTasks.length > 0
            ? `${blockingTasks.length} open review task(s) must be decided before this case can proceed.`
            : 'The verifier required approval before an action may be committed.'}
        </div>
      )}

      {!isClosed && capabilities.canCommit && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs leading-relaxed text-emerald-100">
          <span className="font-semibold">Approved actions are waiting.</span> Nothing has been sent or
          charged yet. Use <span className="font-semibold">Commit approved actions</span> to run the
          deterministic safe commit and dispatcher. If the customer pays first, use{' '}
          <span className="font-semibold">Customer just paid</span> to cancel everything.
        </div>
      )}

      {/* Recovery classification */}
      <Section
        title="Recovery classification"
        subtitle="Assigned only when the case closes. It is derived from payment evidence (source and linked action) and committed interventions, and is never rewritten silently."
        right={classification.closeReason && <CloseReasonBadge reason={classification.closeReason} />}
      >
        {classification.description ? (
          <div className="space-y-3">
            <p className="text-xs leading-relaxed text-zinc-300">{classification.description}</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
                <div className="label-caps">Invoice status</div>
                <div className="mt-1 text-sm font-medium text-zinc-100">{classification.evidence.invoiceStatus ?? '—'}</div>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
                <div className="label-caps">Counting payment</div>
                <div className="mt-1 text-xs leading-relaxed text-zinc-300">
                  {classification.evidence.succeededPayment ? (
                    <>
                      <Badge tone={paymentSourceTone(classification.evidence.succeededPayment.source)}>
                        {paymentSourceLabel(classification.evidence.succeededPayment.source)}
                      </Badge>{' '}
                      <Mono>{classification.evidence.succeededPayment.paymentId}</Mono>{' '}
                      <span>{formatPaise(classification.evidence.succeededPayment.amountPaise)}</span>
                      {classification.evidence.succeededPayment.actionId && (
                        <>
                          {' '}via action <Mono>{classification.evidence.succeededPayment.actionId}</Mono>
                        </>
                      )}
                    </>
                  ) : (
                    <span className="text-zinc-500">No successful payment on this invoice.</span>
                  )}
                </div>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
                <div className="label-caps">Committed interventions</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {classification.evidence.interventions.length > 0 ? (
                    classification.evidence.interventions.map((intervention) => (
                      <Badge key={intervention.actionId} tone="green">
                        {actionTypeLabel(intervention.type)}
                      </Badge>
                    ))
                  ) : (
                    <span className="text-xs text-zinc-500">None</span>
                  )}
                </div>
              </div>
            </div>
            <details className="group">
              <summary className="cursor-pointer select-none text-xs text-zinc-500 hover:text-zinc-200">
                Classification evidence (all actions considered)
              </summary>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 p-3">
                  <div className="label-caps mb-1.5">Actions</div>
                  {classification.evidence.actions.length === 0 ? (
                    <span className="text-xs text-zinc-500">No actions on this case.</span>
                  ) : (
                    <ul className="space-y-1">
                      {classification.evidence.actions.map((action) => (
                        <li key={action.id} className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-300">
                          <Mono>{action.id}</Mono>
                          <span>{actionTypeLabel(action.type)}</span>
                          <StatusBadge status={action.status} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 p-3">
                  <div className="label-caps mb-1.5">Payment-to-action linkage</div>
                  <p className="text-xs leading-relaxed text-zinc-400">
                    Paid by a committed retry of this case:{' '}
                    <span className="font-medium text-zinc-200">
                      {classification.evidence.paidByCommittedRetry ? 'yes' : 'no'}
                    </span>
                    . Only a succeeded payment with source <Mono>retry</Mono> linked to a committed{' '}
                    <Mono>retry_payment</Mono> action counts as recovered revenue.
                  </p>
                </div>
              </div>
            </details>
          </div>
        ) : (
          <EmptyState>
            This case is still {statusLabel(caseInfo.status)}. A recovery classification is assigned when it closes.
          </EmptyState>
        )}
      </Section>

      {/* Customer + invoice + snapshot */}
      <div className="grid gap-4 lg:grid-cols-3">
        <section className="card p-4 sm:p-5">
          <h2 className="text-sm font-semibold tracking-tight text-zinc-100">Customer</h2>
          <dl className="mt-3 space-y-2 text-xs">
            <div>
              <dt className="label-caps">Name</dt>
              <dd className="mt-0.5 text-sm font-medium text-zinc-100">{detail.customer.name}</dd>
            </div>
            <div>
              <dt className="label-caps">Email</dt>
              <dd className="mt-0.5 break-all text-zinc-300">{detail.customer.email}</dd>
            </div>
            <div>
              <dt className="label-caps">Customer ID</dt>
              <dd className="mt-0.5">
                <Mono>{detail.customer.id}</Mono>
              </dd>
            </div>
          </dl>
        </section>

        <section className="card p-4 sm:p-5 lg:col-span-1">
          <h2 className="text-sm font-semibold tracking-tight text-zinc-100">Invoice</h2>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <dt className="label-caps">Internal invoice</dt>
              <dd className="flex items-center gap-1.5">
                <Mono>{invoice.id}</Mono>
                <StatusBadge status={invoice.status} />
              </dd>
            </div>
            <div>
              <dt className="label-caps">Description</dt>
              <dd className="mt-0.5 text-zinc-300">{invoice.description}</dd>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <dt className="label-caps">Amount</dt>
                <dd className="mt-0.5 text-sm font-semibold text-zinc-100">
                  {formatPaise(invoice.amountPaise)}{' '}
                  <span className="text-[11px] font-normal text-zinc-500">{invoice.currency}</span>
                </dd>
              </div>
              <div>
                <dt className="label-caps">Plan</dt>
                <dd className="mt-0.5 text-zinc-300">
                  {invoice.planName} <Mono>({invoice.planId})</Mono>
                </dd>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <dt className="label-caps">Due</dt>
                <dd className="mt-0.5">
                  <Mono>{invoice.dueAt}</Mono>
                </dd>
              </div>
              <div>
                <dt className="label-caps">Paid</dt>
                <dd className="mt-0.5">
                  {invoice.paidAt ? <Mono>{invoice.paidAt}</Mono> : <span className="text-zinc-500">Not paid</span>}
                </dd>
              </div>
            </div>
          </dl>
        </section>

        <section className="card p-4 sm:p-5">
          <h2 className="text-sm font-semibold tracking-tight text-zinc-100">Case at a glance</h2>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <MiniStat label="Proposed actions" value={String(detail.actions.length)} />
            <MiniStat
              label="Approved / committed"
              value={`${detail.actions.filter((action) => action.status === 'approved' || action.status === 'committed').length}`}
            />
            <MiniStat label="Rejected by policy" value={String(detail.actions.filter((action) => action.status === 'rejected').length)} />
            <MiniStat label="Policy evaluations" value={String(detail.kernelDecisions.length)} />
            <MiniStat label="Messages sent" value={String(detail.messages.length)} />
            <MiniStat label="Open review tasks" value={String(openTasks.length)} />
          </div>
          <p className="mt-3 text-[11px] leading-relaxed text-zinc-500">
            AI recommends; deterministic code decides. No recommendation is ever sent, charged or granted
            without passing the policy kernel and the explicit commit step.
          </p>
        </section>
      </div>

      {/* Payment history */}
      <Section
        title="Payment history"
        subtitle="Every attempt on this invoice with its source: the original charge, a recovery retry (linked to its action) or an external payment."
      >
        {detail.payments.length === 0 ? (
          <EmptyState>No payment attempts recorded for this invoice.</EmptyState>
        ) : (
          <ThWrap>
            <table className="min-w-full divide-y divide-zinc-800">
              <thead className="bg-zinc-950/50">
                <tr>
                  <Th>Attempted</Th>
                  <Th>Status</Th>
                  <Th>Source</Th>
                  <Th className="text-right">Amount</Th>
                  <Th>Failure</Th>
                  <Th>Payment</Th>
                  <Th>Linked action</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {detail.payments.map((payment) => (
                  <tr key={payment.id}>
                    <Td className="whitespace-nowrap">
                      <Mono className="text-zinc-300">{payment.attemptedAt}</Mono>
                    </Td>
                    <Td>
                      <StatusBadge status={payment.status} />
                    </Td>
                    <Td>
                      <Badge tone={paymentSourceTone(payment.source)}>{paymentSourceLabel(payment.source)}</Badge>
                    </Td>
                    <Td className="whitespace-nowrap text-right font-medium text-zinc-100">
                      {formatPaise(payment.amountPaise)}
                    </Td>
                    <Td>
                      {payment.failureCode ? (
                        <div>
                          <Mono className="text-rose-300">{payment.failureCode}</Mono>
                          {payment.failureMessage && (
                            <div className="mt-0.5 text-[11px] text-zinc-500">{payment.failureMessage}</div>
                          )}
                        </div>
                      ) : (
                        <span className="text-zinc-600">—</span>
                      )}
                    </Td>
                    <Td>
                      <Mono>{payment.id}</Mono>
                    </Td>
                    <Td>{payment.actionId ? <Mono>{payment.actionId}</Mono> : <span className="text-zinc-600">—</span>}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ThWrap>
        )}
      </Section>

      {/* Action ledger */}
      <Section
        title="Action ledger — before / after"
        subtitle="What the agent proposed (with its source and evidence) next to what the verifier, policy kernel, safe commit and dispatcher actually did."
      >
        {detail.actions.length === 0 ? (
          <EmptyState>No actions were proposed for this case.</EmptyState>
        ) : (
          <div className="space-y-3">
            <ThWrap>
              <table className="min-w-full divide-y divide-zinc-800">
                <thead className="bg-zinc-950/50">
                  <tr>
                    <Th>Proposed (before)</Th>
                    <Th>Agent reason &amp; evidence</Th>
                    <Th>Policy &amp; verifier</Th>
                    <Th>Final outcome &amp; effect (after)</Th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {detail.actions.map((action) => (
                    <LedgerRow key={action.id} action={action} />
                  ))}
                </tbody>
              </table>
            </ThWrap>

            <div className="grid gap-2 sm:grid-cols-2">
              {detail.actions.map((action) => (
                <div key={action.id} className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Mono className="text-zinc-300">{action.id}</Mono>
                    <span className="text-xs font-medium text-zinc-200">{actionTypeLabel(action.type)}</span>
                    <StatusBadge status={action.status} />
                    <Badge tone="neutral">Round {action.round}</Badge>
                  </div>
                  <p className="mt-1 text-[11px] text-zinc-500">{termsSummary(action.terms)}</p>
                  <div className="mt-2 space-y-1.5">
                    <JsonBlock label="Terms JSON" value={action.terms} />
                    <JsonBlock label="Idempotency key" value={{ key: action.idempotencyKey }} />
                    {action.effect && <JsonBlock label="Billing adapter result (effect)" value={action.effect} />}
                    {action.outbox && (
                      <JsonBlock
                        label={`Outbox entry ${action.outbox.id} (${action.outbox.status})`}
                        value={action.outbox}
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Section>

      {/* Policy checks */}
      <Section
        title="Policy checks"
        subtitle="Every evaluation of the nine kernel rules is persisted with its trigger. These deterministic checks — not the model — decide whether an action may proceed."
        right={<Badge tone="neutral">{detail.kernelDecisions.length} evaluation{detail.kernelDecisions.length === 1 ? '' : 's'}</Badge>}
      >
        {detail.kernelDecisions.length === 0 ? (
          <EmptyState>No policy evaluations have run for this case.</EmptyState>
        ) : (
          <div className="space-y-2">
            {detail.kernelDecisions.map((decision, index) => (
              <DecisionCard key={decision.id} decision={decision} defaultOpen={index === 0} />
            ))}
          </div>
        )}
      </Section>

      {/* Review tasks & approvals */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Human review tasks" subtitle="Created by the pipeline or by an approved human_review action.">
          {detail.reviewTasks.length === 0 ? (
            <EmptyState>No human review tasks for this case.</EmptyState>
          ) : (
            <ul className="space-y-2">
              {detail.reviewTasks.map((task) => (
                <li key={task.id} className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-medium text-zinc-100">{task.title}</span>
                    <StatusBadge status={task.status} />
                    <Badge tone="neutral">{task.reason.replaceAll('_', ' ')}</Badge>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-zinc-500">
                    <span>Task <Mono>{task.id}</Mono></span>
                    {task.actionId && (
                      <span>Action <Mono>{task.actionId}</Mono></span>
                    )}
                    <span>Created <Mono>{task.createdAt}</Mono></span>
                    {task.resolvedAt && (
                      <span>Resolved <Mono>{task.resolvedAt}</Mono></span>
                    )}
                  </div>
                  {task.resolution && (
                    <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">Resolution: {task.resolution}</p>
                  )}
                  {task.canDecide && <TaskDecisionButtons taskId={task.id} />}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Approval grants" subtitle="Scoped human approvals that satisfy an approval_required kernel outcome for one action.">
          {detail.approvals.length === 0 ? (
            <EmptyState>No approval grants recorded for this case.</EmptyState>
          ) : (
            <ul className="space-y-2">
              {detail.approvals.map((approval) => (
                <li key={approval.id} className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={statusTone(approval.decision)}>{approval.decision.replaceAll('_', ' ')}</Badge>
                    <Badge tone="neutral">{approval.scope}</Badge>
                    <Mono className="text-zinc-300">{approval.actionId}</Mono>
                  </div>
                  <div className="mt-1.5 text-[11px] text-zinc-500">
                    By {approval.decidedBy} · <Mono>{approval.createdAt}</Mono> · Grant <Mono>{approval.id}</Mono>
                  </div>
                  {approval.reason && <p className="mt-1.5 text-[11px] text-zinc-400">“{approval.reason}”</p>}
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      {/* Outreach & concessions */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Section
          title="Outreach &amp; customer text"
          subtitle="Fixed code templates; the model never writes customer-facing text. Only dispatched messages appear here."
        >
          {detail.messages.length === 0 ? (
            <EmptyState>No messages have been dispatched to this customer.</EmptyState>
          ) : (
            <ul className="space-y-2">
              {detail.messages.map((message) => (
                <li key={message.outboxId} className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone="sky">{messageTypeLabel(message.messageType)}</Badge>
                    <span className="text-[11px] text-zinc-500">
                      Sent <Mono>{message.sentAt}</Mono> · Action <Mono>{message.actionId}</Mono>
                    </span>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap rounded-md border border-zinc-800 bg-zinc-900/60 p-2.5 text-xs leading-relaxed text-zinc-200">
                    {message.body}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section
          title="Concessions &amp; plan-change history"
          subtitle="Discounts and plan changes already on this customer's record (used by policy rule checks)."
        >
          {detail.concessions.length === 0 ? (
            <EmptyState>No discounts or plan changes on record for this customer.</EmptyState>
          ) : (
            <ThWrap>
              <table className="min-w-full divide-y divide-zinc-800">
                <thead className="bg-zinc-950/50">
                  <tr>
                    <Th>Created</Th>
                    <Th>Type</Th>
                    <Th>Terms</Th>
                    <Th>Status</Th>
                    <Th>Source</Th>
                    <Th>Invoice</Th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {detail.concessions.map((record) => (
                    <tr key={record.actionId}>
                      <Td className="whitespace-nowrap">
                        <Mono className="text-zinc-300">{record.createdAt}</Mono>
                      </Td>
                      <Td>{actionTypeLabel(record.type)}</Td>
                      <Td>{termsSummary(record.terms)}</Td>
                      <Td>
                        <StatusBadge status={record.status} />
                      </Td>
                      <Td>
                        <Badge tone="neutral">{record.sourceLabel}</Badge>
                      </Td>
                      <Td>
                        <Mono>{record.invoiceId}</Mono>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ThWrap>
          )}
        </Section>
      </div>

      {/* Evidence dossier */}
      <Section
        title="Evidence dossier"
        subtitle="Facts gathered by deterministic read tools before any model call. Recommendations may only cite these evidence IDs."
      >
        {!detail.dossier ? (
          <EmptyState>No dossier was created for this case.</EmptyState>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-500">
              <span>Dossier <Mono>{detail.dossier.id}</Mono></span>
              <span>Captured <Mono>{detail.dossier.createdAt}</Mono></span>
              <span>{detail.dossier.facts.length} fact{detail.dossier.facts.length === 1 ? '' : 's'}</span>
            </div>
            <ul className="grid gap-2 md:grid-cols-2">
              {detail.dossier.facts.map((fact) => (
                <li key={fact.id} className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
                  <div className="flex items-center gap-2">
                    <Badge tone="sky">{fact.id}</Badge>
                    <span className="text-[11px] text-zinc-500">{fact.kind.replaceAll('_', ' ')}</span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-zinc-300">{fact.statement}</p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Section>

      {/* Agent timeline */}
      <Section
        title="Agent timeline (trace)"
        subtitle="Ordered record of every step: actor, decision, reason, measured duration (ms) and sanitized input/output."
        right={<Badge tone="neutral">{detail.traces.length} step{detail.traces.length === 1 ? '' : 's'}</Badge>}
      >
        {detail.traces.length === 0 ? (
          <EmptyState>No trace steps recorded for this case.</EmptyState>
        ) : (
          <ol className="relative space-y-2.5">
            {detail.traces.map((trace) => (
              <TraceRow key={trace.id} trace={trace} />
            ))}
          </ol>
        )}
      </Section>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2">
      <div className="label-caps">{label}</div>
      <div className="mt-0.5 text-lg font-semibold leading-tight text-zinc-100">{value}</div>
    </div>
  );
}

function LedgerRow({ action }: { action: ActionLedgerRow }) {
  const outbox = action.outbox;
  return (
    <tr>
      <Td className="min-w-[190px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-semibold text-zinc-100">{actionTypeLabel(action.type)}</span>
          <Badge tone="neutral">Round {action.round}</Badge>
        </div>
        <div className="mt-1 text-zinc-300">{termsSummary(action.terms)}</div>
        <div className="mt-1.5">
          <SourceBadge source={action.source} />
        </div>
        <div className="mt-1.5">
          <Mono>{action.id}</Mono>
        </div>
        <div className="mt-0.5">
          <Mono>{action.createdAt}</Mono>
        </div>
      </Td>
      <Td className="min-w-[190px]">
        {action.reason ? (
          <p className="text-zinc-300">{action.reason}</p>
        ) : (
          <span className="text-zinc-600">No reason recorded.</span>
        )}
        <div className="mt-1.5 flex flex-wrap gap-1">
          {action.evidenceIds.length > 0 ? (
            action.evidenceIds.map((evidenceId) => (
              <Badge key={evidenceId} tone="sky">
                {evidenceId}
              </Badge>
            ))
          ) : (
            <span className="text-[11px] text-zinc-600">No evidence cited</span>
          )}
        </div>
        <div className="mt-1.5 text-[11px] text-zinc-500">
          Verifier:{' '}
          {action.verifierVerdict ? (
            <>
              <Badge tone={statusTone(action.verifierVerdict)}>{statusLabel(action.verifierVerdict)}</Badge>
              {action.verifierReason && <span className="mt-0.5 block">“{action.verifierReason}”</span>}
            </>
          ) : (
            <span className="text-zinc-600">not run</span>
          )}
        </div>
      </Td>
      <Td className="min-w-[190px]">
        {action.latestDecision ? (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              <OutcomeBadge outcome={action.latestDecision.outcome} />
              <Badge tone="neutral">{triggerLabel(action.latestDecision.trigger)}</Badge>
            </div>
            <div className="mt-1 text-[11px] text-zinc-500">
              9-rule kernel · <Mono>{action.latestDecision.checkedAt}</Mono>
            </div>
            {action.latestDecision.failures.length > 0 && (
              <ul className="mt-1.5 space-y-1">
                {action.latestDecision.failures.map((failure) => (
                  <li key={failure.code} className="text-[11px] leading-relaxed text-rose-300">
                    <Mono className="text-rose-300">{failure.code}</Mono>
                    <span className="mt-0.5 block text-zinc-400">{failure.message}</span>
                  </li>
                ))}
              </ul>
            )}
            {action.latestDecision.satisfiedApprovalId && (
              <div className="mt-1.5 text-[11px] text-zinc-500">
                Satisfied by approval <Mono>{action.latestDecision.satisfiedApprovalId}</Mono>
              </div>
            )}
          </>
        ) : (
          <span className="text-zinc-600">Not evaluated yet.</span>
        )}
      </Td>
      <Td className="min-w-[200px]">
        <StatusBadge status={action.status} />
        {action.type === 'no_action' && (
          <p className="mt-1 text-[11px] text-zinc-500">No financial or customer action — recorded as the outcome of the run.</p>
        )}
        {outbox ? (
          <div className="mt-1.5 space-y-1 text-[11px] text-zinc-400">
            <div className="flex flex-wrap items-center gap-1.5">
              <span>Outbox</span>
              <Mono className="text-zinc-300">{outbox.id}</Mono>
              <StatusBadge status={outbox.status} />
            </div>
            <div>
              Attempts: {outbox.attempts}
              {outbox.dispatchedAt && (
                <>
                  {' '}· dispatched <Mono className="text-zinc-300">{outbox.dispatchedAt}</Mono>
                </>
              )}
            </div>
            {outbox.lastError && <div className="text-rose-300">Last error: {outbox.lastError}</div>}
          </div>
        ) : (
          <p className="mt-1 text-[11px] text-zinc-600">No outbox entry (only approved actions are committed).</p>
        )}
        {action.effect ? (
          <div className="mt-1.5 rounded-md border border-emerald-500/20 bg-emerald-500/5 px-2 py-1.5 text-[11px] leading-relaxed text-emerald-200">
            Adapter effect recorded at <Mono className="text-emerald-200">{action.effect.createdAt}</Mono>
            <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-all text-[10px] text-emerald-100/80">
              {JSON.stringify(action.effect.result)}
            </pre>
          </div>
        ) : (
          <p className="mt-1 text-[11px] text-zinc-600">No billing effect.</p>
        )}
        <div className="mt-1.5">
          <Mono>idem {action.idempotencyKey.slice(0, 16)}…</Mono>
        </div>
      </Td>
    </tr>
  );
}

function DecisionCard({ decision, defaultOpen }: { decision: KernelDecisionModel; defaultOpen: boolean }) {
  return (
    <details
      open={defaultOpen}
      className="group rounded-lg border border-zinc-800 bg-zinc-950/50 open:bg-zinc-950/70"
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2.5 marker:hidden">
        <span className="text-zinc-500 transition-transform group-open:rotate-90">▸</span>
        <OutcomeBadge outcome={decision.outcome} />
        <Badge tone="neutral">{triggerLabel(decision.trigger)}</Badge>
        <span className="text-xs font-medium text-zinc-200">
          {decision.actionType ? actionTypeLabel(decision.actionType) : 'Action'}
        </span>
        <Mono className="text-zinc-400">{decision.actionId}</Mono>
        {decision.failures.length > 0 && (
          <span className="text-[11px] text-rose-300">
            {decision.failures.map((failure) => failure.code).join(', ')}
          </span>
        )}
        <span className="ml-auto text-[11px] text-zinc-500">
          <Mono>{decision.checkedAt}</Mono>
        </span>
      </summary>
      <div className="border-t border-zinc-800 px-3 py-3">
        <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-zinc-500">
          <span>Decision <Mono>{decision.id}</Mono></span>
          {decision.satisfiedApprovalId && <span>Satisfied approval <Mono>{decision.satisfiedApprovalId}</Mono></span>}
          {decision.cancelPendingActions && <span className="text-amber-300">Cancels pending actions (invoice paid)</span>}
        </div>
        {decision.failures.length > 0 && (
          <ul className="mb-3 space-y-1">
            {decision.failures.map((failure) => (
              <li key={failure.code} className="rounded-md border border-rose-500/20 bg-rose-500/5 px-2.5 py-1.5 text-[11px] leading-relaxed text-zinc-300">
                <Mono className="text-rose-300">{failure.code}</Mono> — {failure.message}
              </li>
            ))}
          </ul>
        )}
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="min-w-full divide-y divide-zinc-800">
            <thead className="bg-zinc-950/60">
              <tr>
                <Th>Rule</Th>
                <Th>Name</Th>
                <Th>Result</Th>
                <Th>Detail</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {decision.checks.map((check) => (
                <tr key={check.rule}>
                  <Td>
                    <Mono className="text-zinc-300">R{check.rule}</Mono>
                  </Td>
                  <Td className="whitespace-nowrap text-zinc-200">{check.name}</Td>
                  <Td>
                    <OutcomeBadge outcome={check.outcome} />
                  </Td>
                  <Td>{check.detail || <span className="text-zinc-600">—</span>}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  );
}

function TaskDecisionButtons({ taskId }: { taskId: string }) {
  const router = useRouter();
  const decideFn = useServerFn(decideReviewTaskFn);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: 'approved' | 'rejected') {
    setPending(decision);
    setError(null);
    try {
      const result = await decideFn({
        data: {
          taskId,
          decision,
          reason: decision === 'approved' ? 'Approved on case detail' : 'Rejected on case detail',
        },
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      await router.invalidate();
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={() => decide('approved')}
        disabled={pending !== null}
        className="inline-flex items-center justify-center rounded-lg bg-emerald-500 px-2.5 py-1.5 text-xs font-semibold text-emerald-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
      >
        {pending === 'approved' ? 'Approving…' : 'Approve'}
      </button>
      <button
        type="button"
        onClick={() => decide('rejected')}
        disabled={pending !== null}
        className="inline-flex items-center justify-center rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:border-zinc-800 disabled:bg-zinc-900 disabled:text-zinc-600"
      >
        {pending === 'rejected' ? 'Rejecting…' : 'Reject'}
      </button>
      <span className="text-[11px] text-zinc-500">Human approval only satisfies the approval requirement; the kernel rechecks and the verifier still runs.</span>
      {error && (
        <span role="alert" className="w-full rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200">
          {error}
        </span>
      )}
    </div>
  );
}

function TraceRow({ trace }: { trace: TraceModel }) {
  return (
    <li className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 px-1 font-mono text-[10px] text-zinc-400">
            {trace.seq}
          </span>
          <span className="text-xs font-semibold text-zinc-100">{stepLabel(trace.step)}</span>
          <Badge tone={actorTone(trace.actor)}>{actorLabel(trace.actor)}</Badge>
          {trace.decision && <StatusBadge status={trace.decision} />}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 text-[11px] text-zinc-500">
          <span title="Measured wall-clock duration of the step">
            {trace.durationMs} ms
          </span>
          <Mono>{trace.createdAt}</Mono>
        </div>
      </div>
      {trace.reason && <p className="mt-1.5 text-xs leading-relaxed text-zinc-300">{trace.reason}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <JsonBlock label="Input" value={trace.input} />
        <JsonBlock label="Output" value={trace.output} />
      </div>
    </li>
  );
}
