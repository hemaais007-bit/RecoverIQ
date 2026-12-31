import { useState } from 'react';
import { Link, createFileRoute, useRouter } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  History,
  LockKeyhole,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { getApprovalsFn } from '../server/workspace-functions.ts';
import type { ApprovalQueueItem } from '../server/workspace.ts';
import { decideReviewTaskFn } from '../server/functions.ts';
import { formatPaise } from '../domain/money.ts';
import { formatDateTime, humanize } from '../lib/format.ts';
import {
  EmptyState,
  ErrorNotice,
  Modal,
  PageHeader,
  Pill,
  SectionCard,
  SuccessNotice,
} from '../components/ui.tsx';

export const Route = createFileRoute('/approvals')({
  loader: async () => getApprovalsFn(),
  pendingComponent: ApprovalsPending,
  errorComponent: ApprovalsError,
  component: ApprovalsPage,
});

type Decision = 'approved' | 'rejected';

function ApprovalsPage() {
  const data = Route.useLoaderData();
  const router = useRouter();
  const decideFn = useServerFn(decideReviewTaskFn);
  const [target, setTarget] = useState<{ item: ApprovalQueueItem; decision: Decision } | null>(null);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function openDialog(item: ApprovalQueueItem, decision: Decision) {
    setTarget({ item, decision });
    setReason(decision === 'approved' ? 'Approved after review of policy and evidence' : 'Rejected after review of policy and evidence');
    setError(null);
    setNotice(null);
  }

  async function confirmDecision() {
    if (!target) return;
    setPending(true);
    setError(null);
    try {
      const result = await decideFn({
        data: {
          taskId: target.item.taskId,
          decision: target.decision,
          reason: reason.trim() || undefined,
        },
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const returned = result.data;
      setTarget(null);
      setNotice(
        target.decision === 'approved'
          ? `Approval recorded for ${target.item.customerName}. Grant ${returned.grantId}. The case is now ${humanize(returned.caseStatus)}. Nothing has been executed: open the case to commit approved actions.`
          : `Rejection recorded for ${target.item.customerName}. Case status: ${humanize(returned.caseStatus)}${returned.closeReason ? ` (${humanize(returned.closeReason)})` : ''}. No action will be executed.`,
      );
      await router.invalidate();
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Approvals"
        title="Approvals"
        description="Review and authorise recommended actions that need a human grant. A grant satisfies the approval requirement; it does not execute or override policy."
        actions={
          <>
            <Pill tone={data.pending.length > 0 ? 'warning' : 'success'}>{data.pending.length} pending</Pill>
            <Link to="/queue" className="btn btn-secondary btn-sm">
              Recovery queue <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </>
        }
      />

      {notice && <SuccessNotice>{notice}</SuccessNotice>}
      {error && !target && <ErrorNotice>{error}</ErrorNotice>}

      <div className="grid gap-4 xl:grid-cols-12">
        <div className="space-y-4 xl:col-span-8">
          <SectionCard
            title="Pending approval queue"
            subtitle="Only approval_required and verifier_hold tasks are decidable here. Data, research and model holds cannot be approved around."
            action={<Pill tone="neutral">{data.pending.length} task(s)</Pill>}
          >
            {data.pending.length === 0 ? (
              <EmptyState
                icon={ShieldCheck}
                title="No approvals pending"
                description="There are no open approval tasks in the current database. Run Scenario 5 (High-value approval) from the Overview to create one."
                action={
                  <Link to="/" className="btn btn-secondary btn-sm">
                    Run a scenario
                  </Link>
                }
              />
            ) : (
              <div className="space-y-3">
                {data.pending.map((item) => (
                  <article key={item.taskId} className="rounded-2xl border border-[var(--border)] bg-[var(--surface-3)] p-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--surface)] text-[var(--primary)] ring-1 ring-[var(--border)]">
                            <UserCheck className="h-4 w-4" aria-hidden="true" />
                          </span>
                          <div>
                            <p className="text-sm font-semibold tracking-tight text-[var(--text)]">{item.customerName}</p>
                            <p className="text-[10.5px] text-[var(--muted)]">{item.customerEmail} · {item.invoiceId}</p>
                          </div>
                        </div>
                        <p className="mt-2 text-xs font-medium text-[var(--text)]">{item.taskTitle}</p>
                        <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">{item.actionReason ?? 'No model reason text stored.'}</p>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:flex-col sm:items-end">
                        <Pill tone={item.risk === 'high' ? 'danger' : 'warning'} title={item.riskBasis}>
                          Risk: {item.risk === 'high' ? 'High' : 'Medium'}
                        </Pill>
                        <span className="text-[10.5px] text-[var(--muted)]">{formatDateTime(item.createdAt)}</span>
                      </div>
                    </div>

                    <dl className="mt-3 grid gap-2 text-[11px] sm:grid-cols-3">
                      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5">
                        <dt className="text-[10px] uppercase tracking-[0.07em] text-[var(--muted)]">Proposed action</dt>
                        <dd className="mt-1 font-semibold text-[var(--text)]">{item.actionTypeLabel}</dd>
                        <dd className="mt-0.5 text-[10.5px] text-[var(--muted)]">{item.termsSummary}</dd>
                      </div>
                      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5">
                        <dt className="text-[10px] uppercase tracking-[0.07em] text-[var(--muted)]">Amount</dt>
                        <dd className="mt-1 font-semibold text-[var(--text)]">{formatPaise(item.amountPaise)}</dd>
                        <dd className="mt-0.5 text-[10.5px] text-[var(--muted)]">{item.taskReason === 'approval_required' ? 'Policy approval required' : 'Verifier hold approval'}</dd>
                      </div>
                      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5">
                        <dt className="text-[10px] uppercase tracking-[0.07em] text-[var(--muted)]">Approval reason</dt>
                        <dd className="mt-1 text-[10.5px] leading-relaxed text-[var(--text)]">{item.riskBasis}</dd>
                      </div>
                    </dl>

                    {item.policyFailures.length > 0 && (
                      <ul className="mt-3 space-y-1 rounded-xl border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] bg-[var(--warning-soft)] px-3 py-2.5">
                        {item.policyFailures.map((failure) => (
                          <li key={failure.code} className="text-[10.5px] leading-relaxed text-[var(--text)]">
                            <span className="font-mono font-semibold text-[var(--warning)]">{failure.code}</span> — {failure.message}
                          </li>
                        ))}
                      </ul>
                    )}

                    <div className="mt-3.5 flex flex-col gap-2 border-t border-[var(--border)] pt-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Pill tone="neutral">Decision by {data.operator}</Pill>
                        <Link to="/decision" search={{ case: item.caseId }} className="text-[11px] font-semibold text-[var(--primary)] hover:underline">
                          Review decision details
                        </Link>
                      </div>
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => openDialog(item, 'rejected')} className="btn btn-danger btn-sm">
                          <X className="h-3.5 w-3.5" aria-hidden="true" /> Reject
                        </button>
                        <button type="button" onClick={() => openDialog(item, 'approved')} className="btn btn-primary btn-sm">
                          <Check className="h-3.5 w-3.5" aria-hidden="true" /> Approve
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </SectionCard>

          <div className="panel flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:p-5">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--primary-soft)] text-[var(--primary)]">
              <LockKeyhole className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-[13px] font-semibold text-[var(--text)]">What an approval does — and does not do</h2>
              <ul className="mt-1.5 space-y-1 text-[11px] leading-relaxed text-[var(--muted)]">
                <li>• It records a scoped grant for one exact action and its terms.</li>
                <li>• The policy kernel rechecks the action. The verifier still runs. Fraud and policy restrictions cannot be overridden.</li>
                <li>• Nothing is sent, charged or dispatched until you press “Commit approved actions” on the case detail.</li>
                <li>• Every decision is appended to the approval history and audit trail with the fixed demo operator.</li>
              </ul>
            </div>
          </div>
        </div>

        <div className="xl:col-span-4">
          <SectionCard
            title="Approval history"
            subtitle="Stored approval grants, newest first."
            action={<Pill tone="neutral">{data.history.length} grant(s)</Pill>}
            className="xl:sticky xl:top-24"
            bodyClassName="!max-h-[640px] !overflow-y-auto scroll-thin"
          >
            {data.history.length === 0 ? (
              <EmptyState icon={History} title="No approval history yet" description="Recorded human decisions will appear here with their grant ID and scope." compact />
            ) : (
              <ul className="space-y-2.5">
                {data.history.map((item) => (
                  <li key={item.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-[var(--text)]">{item.customerName}</p>
                        <p className="mt-0.5 text-[10.5px] text-[var(--muted)]">{item.actionType ? humanize(item.actionType) : 'Action'} · {item.termsSummary}</p>
                      </div>
                      <Pill tone={item.decision === 'approved' ? 'success' : 'danger'}>{humanize(item.decision)}</Pill>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-1.5 text-[10px] text-[var(--muted)]">
                      <span>Amount: <span className="font-medium text-[var(--text)]">{formatPaise(item.amountPaise)}</span></span>
                      <span>Scope: {humanize(item.scope)}</span>
                      <span className="col-span-2">By {item.decidedBy}</span>
                      <span className="col-span-2 font-mono">{formatDateTime(item.createdAt)}</span>
                      <span className="col-span-2 truncate font-mono">Grant {item.id}</span>
                    </div>
                    {item.reason && <p className="mt-1.5 text-[10.5px] leading-relaxed text-[var(--muted)]">“{item.reason}”</p>}
                    <Link to="/cases/$caseId" params={{ caseId: item.caseId }} className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--primary)] hover:underline">
                      Open case {item.caseId} <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        </div>
      </div>

      <Modal
        open={target !== null}
        onClose={() => {
          if (!pending) setTarget(null);
        }}
        title={target?.decision === 'approved' ? 'Approve this recovery action?' : 'Reject this recovery action?'}
        description={
          target?.decision === 'approved'
            ? 'This records a scoped human approval grant. It does not commit, send or charge anything.'
            : 'This records a human rejection. The action will not be executed.'
        }
        footer={
          <>
            <button type="button" onClick={() => setTarget(null)} disabled={pending} className="btn btn-secondary btn-sm">
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmDecision}
              disabled={pending}
              className={target?.decision === 'approved' ? 'btn btn-primary btn-sm' : 'btn btn-danger btn-sm'}
            >
              {pending ? 'Recording…' : target?.decision === 'approved' ? 'Confirm approval' : 'Confirm rejection'}
            </button>
          </>
        }
      >
        {target && (
          <div className="space-y-3">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--text)]">{target.item.customerName}</span>
                <Pill tone={target.item.risk === 'high' ? 'danger' : 'warning'}>Risk: {target.item.risk === 'high' ? 'High' : 'Medium'}</Pill>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-[var(--text)]">
                {target.item.actionTypeLabel} — {target.item.termsSummary} · {formatPaise(target.item.amountPaise)}
              </p>
              <p className="mt-1 text-[10.5px] text-[var(--muted)]">
                {target.item.invoiceId} · case {target.item.caseId} · task {target.item.taskId}
              </p>
              <p className="mt-1.5 text-[10.5px] leading-relaxed text-[var(--muted)]">{target.item.riskBasis}</p>
            </div>
            <div>
              <label htmlFor="approval-reason" className="label-caps">
                Decision note (optional)
              </label>
              <textarea
                id="approval-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={500}
                rows={3}
                className="input mt-1.5 resize-y"
                placeholder="Add a short reason for the audit trail"
              />
            </div>
            {target.decision === 'approved' ? (
              <p className="flex gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-3)] px-3 py-2 text-[10.5px] leading-relaxed text-[var(--muted)]">
                <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]" aria-hidden="true" />
                Recorded as {data.operator}. The kernel rechecks and the verifier still runs. Commit is a separate step on the case detail.
              </p>
            ) : (
              <p className="flex gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-3)] px-3 py-2 text-[10.5px] leading-relaxed text-[var(--muted)]">
                <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--critical)]" aria-hidden="true" />
                Recorded as {data.operator}. Rejection is written to the approval history and the audit trail.
              </p>
            )}
            {error && <ErrorNotice>{error}</ErrorNotice>}
          </div>
        )}
      </Modal>
    </div>
  );
}

function ApprovalsPending() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading approvals">
      <div className="shimmer h-10 w-56 rounded-xl" />
      <div className="grid gap-4 xl:grid-cols-12">
        <div className="shimmer h-96 rounded-2xl xl:col-span-8" />
        <div className="shimmer h-96 rounded-2xl xl:col-span-4" />
      </div>
    </div>
  );
}

function ApprovalsError({ error }: { error: unknown }) {
  return (
    <div className="panel mx-auto max-w-xl p-6">
      <p className="label-caps text-[var(--critical)]">Failed to load approvals</p>
      <h1 className="mt-2 text-lg font-semibold text-[var(--text)]">The approval queue could not be loaded</h1>
      <div className="mt-3">
        <ErrorNotice>{error instanceof Error ? error.message : String(error)}</ErrorNotice>
      </div>
    </div>
  );
}
