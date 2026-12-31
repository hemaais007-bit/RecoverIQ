import { useState } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import {
  ArrowUpRight,
  Bell,
  Building2,
  CircleAlert,
  Database,
  LockKeyhole,
  MessageSquare,
  Percent,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  UserCheck,
  Users,
} from 'lucide-react';
import { getSettingsFn } from '../server/workspace-functions.ts';
import { formatPaise } from '../domain/money.ts';
import { formatDateTime, humanize } from '../lib/format.ts';
import { EmptyState, ErrorNotice, PageHeader, Pill, Tabs } from '../components/ui.tsx';

export const Route = createFileRoute('/settings')({
  loader: async () => getSettingsFn(),
  pendingComponent: SettingsPending,
  errorComponent: SettingsError,
  component: SettingsPage,
});

function ReadOnlySwitch({
  label,
  description,
  checked = true,
}: {
  label: string;
  description: string;
  checked?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-xl border border-[var(--border)] bg-[var(--surface-3)] px-3.5 py-3">
      <div className="min-w-0">
        <p className="text-xs font-semibold text-[var(--text)]">{label}</p>
        <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">{description}</p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <span
          role="switch"
          aria-checked={checked}
          aria-disabled="true"
          aria-label={`${label} (read-only, fixed in code)`}
          title="Read-only in this build. Change requires a code deployment."
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
            checked ? 'bg-[var(--primary)]' : 'bg-[var(--border-strong)]'
          } opacity-80`}
        >
          <span className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm ${checked ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
        </span>
        <span className="text-[9.5px] font-medium uppercase tracking-[0.06em] text-[var(--muted)]">Read-only</span>
      </div>
    </div>
  );
}

function ConfigCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3.5">
      <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">{label}</p>
      <p className="mt-1.5 text-sm font-semibold tracking-tight text-[var(--text)]">{value}</p>
      {hint && <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--muted)]">{hint}</p>}
    </div>
  );
}

function SettingsPage() {
  const data = Route.useLoaderData();
  const [tab, setTab] = useState('workspace');
  const { policy } = data;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Settings"
        title="Settings"
        description="Review workspace, recovery policy and access facts. This build is read-only so the screen never implies a policy change was saved when the backend did not change."
        actions={
          <>
            <Pill tone="warning">Read-only reference</Pill>
            <Link to="/audit" className="btn btn-secondary btn-sm">
              Audit trail <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </>
        }
      />

      <div className="grid gap-4 xl:grid-cols-12">
        <section className="panel min-w-0 overflow-hidden xl:col-span-8">
          <Tabs
            className="px-3 pt-2 sm:px-4"
            value={tab}
            onChange={setTab}
            tabs={[
              { id: 'workspace', label: 'Workspace' },
              { id: 'policy', label: 'Recovery policy' },
              { id: 'retries', label: 'Retries & messages' },
              { id: 'approvals', label: 'Approvals & risk' },
              { id: 'access', label: 'Access & notifications' },
            ]}
          />

          <div className="p-4 sm:p-5">
            {tab === 'workspace' && (
              <div className="space-y-4">
                <div>
                  <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text)]">Workspace settings</h2>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
                    Current configuration facts read from the server. These values are fixed in this demo build.
                  </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3.5 sm:col-span-2">
                    <div className="flex items-center gap-2">
                      <Building2 className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
                      <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">Workspace</p>
                    </div>
                    <p className="mt-1.5 text-lg font-semibold tracking-tight text-[var(--text)]">{data.workspace.name}</p>
                    <p className="mt-1 text-[11px] text-[var(--muted)]">
                      Single-tenant demo · Currency {data.workspace.currency} · Simulated payments only
                    </p>
                  </div>
                  <ConfigCard label="Simulated clock" value={formatDateTime(data.simNow)} hint="All policy timestamps use this clock in UTC, never the real database clock." />
                  <ConfigCard label="Model mode" value={data.modelMode} hint={data.modelMode === 'unset' ? 'New scenario runs will hold with model_not_configured.' : 'Model mode for new scenario runs.'} />
                  <ConfigCard label="Database engine" value={data.usingDevPglite ? 'PGlite (development memory)' : 'PostgreSQL'} hint={data.usingDevPglite ? 'RECOVERIQ_DEV_PGLITE=1. Data resets when the dev server restarts.' : 'Connected through DATABASE_URL.'} />
                  <ConfigCard label="Fixed operator" value={data.workspace.operator} hint="The server fixes this identity. Callers cannot supply a different decidedBy value." />
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3.5">
                  <div className="flex items-center gap-2">
                    <Database className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
                    <h3 className="text-xs font-semibold text-[var(--text)]">Current database facts</h3>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      ['Customers', data.counts.customers],
                      ['Invoices', data.counts.invoices],
                      ['Payments', data.counts.payments],
                      ['Cases', data.counts.cases],
                      ['Open review tasks', data.counts.openReviewTasks],
                      ['Approval grants', data.counts.approvalGrants],
                      ['Audit steps', data.counts.auditSteps],
                    ].map(([label, value]) => (
                      <div key={String(label)} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
                        <p className="text-[10px] text-[var(--muted)]">{label}</p>
                        <p className="mt-1 text-lg font-semibold text-[var(--text)]">{value}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {tab === 'policy' && (
              <div className="space-y-4">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text)]">Recovery policy configuration</h2>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
                      Values come from the deterministic policy kernel constants. They are not stored in editable
                      database settings, so controls on this page are intentionally disabled.
                    </p>
                  </div>
                  <Pill tone="neutral">Fixed in code</Pill>
                </div>

                <div className="space-y-2.5">
                  <ReadOnlySwitch
                    label="Auto-retry for eligible invoices"
                    description={`Policy permits up to ${policy.maxRetriesPerInvoice} retries per invoice, at least ${policy.minRetrySpacingHours} hours apart. A retry is not automatic execution: safe commit and the dispatcher still control it.`}
                  />
                  <ReadOnlySwitch
                    label="Block retry for fraud-coded failures"
                    description={`Fraud failure codes (${policy.fraudFailureCodes.join(', ')}) block retries and concessions under Rule 1.`}
                  />
                  <ReadOnlySwitch
                    label="Require approval above discount threshold"
                    description={`A discount worth more than ${formatPaise(policy.discountApprovalAbovePaise)} needs a human grant. Any concession on an invoice of at least ${formatPaise(policy.highValueInvoicePaise)} also needs approval.`}
                  />
                  <ReadOnlySwitch
                    label="Block recovery for high-risk customers"
                    description="Fraud-coded failures, data holds and policy rejections block execution. Human approval cannot override mandatory fraud or policy restrictions."
                  />
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  <ConfigCard label="Maximum discount" value={`${policy.maxDiscountPercent}%`} hint="Hard upper bound for a proposed discount." />
                  <ConfigCard label="Maximum pause" value={`${policy.maxPauseDays} days`} hint="Longer pauses fail the policy bounds rule." />
                  <ConfigCard label="Concession window" value={`${policy.concessionWindowMonths} months`} hint="Rolling per-customer window for discount, pause and downgrade." />
                  <ConfigCard label="Max per customer per kind" value={String(policy.maxPerCustomerPerKind)} hint="For example, one discount per customer per window." />
                  <ConfigCard label="Max concession per invoice" value={String(policy.maxPerInvoice)} hint="Any kind of concession counts toward this limit." />
                  <ConfigCard label="High-value invoice threshold" value={formatPaise(policy.highValueInvoicePaise)} hint="Any concession at or above this amount needs human approval." />
                  <ConfigCard label="Discount approval threshold" value={formatPaise(policy.discountApprovalAbovePaise)} hint="Discount value strictly above this needs human approval." />
                  <ConfigCard label="Allowed approval task reasons" value={policy.approvalTaskReasons.map(humanize).join(', ')} hint="Only these human review tasks can be approved or rejected." />
                  <ConfigCard label="Counted action statuses" value={policy.countedStatuses.map(humanize).join(', ')} hint="Rejected and cancelled actions never count against limits." />
                </div>
              </div>
            )}

            {tab === 'retries' && (
              <div className="space-y-4">
                <div>
                  <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text)]">Automatic retry settings</h2>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
                    Retry limits enforced by the policy kernel. Retries are queued by safe commit and run only when due
                    according to the simulated clock.
                  </p>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-3">
                  <ConfigCard label="Retry limit per invoice" value={`${policy.maxRetriesPerInvoice} retries`} hint="A fourth retry proposal fails policy." />
                  <ConfigCard label="Minimum retry spacing" value={`${policy.minRetrySpacingHours} hours`} hint="Retries closer than this are rejected." />
                  <ConfigCard label="Execution path" value="Commit → Dispatcher" hint="No retry executes directly from a recommendation." />
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3.5">
                  <div className="flex items-center gap-2">
                    <SlidersHorizontal className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
                    <h3 className="text-xs font-semibold text-[var(--text)]">How a retry becomes a payment attempt</h3>
                  </div>
                  <ol className="mt-2.5 space-y-1.5 text-[11px] leading-relaxed text-[var(--muted)]">
                    <li>1. The model proposes a <span className="font-mono text-[10.5px]">retry_payment</span> action with a retry time.</li>
                    <li>2. The policy kernel checks fraud, invoice state, spacing and retry count.</li>
                    <li>3. An approved action enters the outbox only after explicit safe commit.</li>
                    <li>4. The dispatcher runs due entries once and records an idempotent billing-adapter effect.</li>
                    <li>5. Reconciliation links the payment to its action. Only a verified succeeded retry counts as recovered revenue.</li>
                  </ol>
                </div>

                <div>
                  <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text)]">Customer messages</h2>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
                    Customer-facing text uses fixed predefined templates. The model never writes a message body.
                  </p>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-3">
                  <ConfigCard label="Message spacing" value={`${policy.minMessageSpacingHours} hours`} hint="Minimum gap between messages for the same invoice context." />
                  <ConfigCard label="Allowed template count" value={`${policy.allowedMessageTypes.length} templates`} hint="Only listed template types pass policy." />
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3.5 sm:col-span-1">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">Delivery rule</p>
                    <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text)]">
                      Messages appear in outreach history only after dispatch succeeds. A queued message is not shown as sent.
                    </p>
                  </div>
                </div>
                <ul className="grid gap-2 sm:grid-cols-2">
                  {data.messageTemplates.map((template) => (
                    <li key={template.type} className="flex items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-3)] px-3.5 py-2.5">
                      <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="text-[11.5px] font-semibold text-[var(--text)]">{template.label}</p>
                        <p className="font-mono text-[9.5px] text-[var(--muted)]">{template.type}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {tab === 'approvals' && (
              <div className="space-y-4">
                <div>
                  <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text)]">Approval thresholds</h2>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
                    Policy requires a scoped human grant when these limits are crossed. Approval never authorises a
                    fraud-coded or policy-blocked action.
                  </p>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <ConfigCard label="High-value invoice threshold" value={formatPaise(policy.highValueInvoicePaise)} hint="Any concession on an invoice at or above this value requires approval." />
                  <ConfigCard label="Discount approval threshold" value={formatPaise(policy.discountApprovalAbovePaise)} hint="Discount value strictly above this amount requires approval." />
                  <ConfigCard label="Maximum discount" value={`${policy.maxDiscountPercent}%`} hint="No approval can grant a discount above this maximum." />
                  <ConfigCard label="Maximum pause" value={`${policy.maxPauseDays} days`} hint="No approval can grant a pause longer than this maximum." />
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3.5">
                  <div className="flex items-center gap-2">
                    <LockKeyhole className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
                    <h3 className="text-xs font-semibold text-[var(--text)]">Approval rules that cannot be overridden</h3>
                  </div>
                  <ul className="mt-2 space-y-1.5 text-[11px] leading-relaxed text-[var(--muted)]">
                    <li>• Fraud failure codes block retries and concessions. A human grant cannot bypass Rule 1.</li>
                    <li>• Concession frequency limits count against stored actions. Approval cannot create a second discount in the window.</li>
                    <li>• Only tasks with reason <span className="font-mono text-[10.5px]">approval_required</span> or <span className="font-mono text-[10.5px]">verifier_hold</span> are decidable.</li>
                    <li>• Data holds, research failures, model failures and dispatch failures cannot be approved around.</li>
                    <li>• An approved action still needs safe commit. Approval itself sends and charges nothing.</li>
                  </ul>
                </div>

                <div>
                  <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text)]">High-risk customer restrictions</h2>
                  <div className="mt-2 space-y-2.5">
                    <ReadOnlySwitch
                      label="Block retry and concessions on fraud failure codes"
                      description={`Codes: ${policy.fraudFailureCodes.join(', ')}. These are mandatory restrictions.`}
                    />
                    <ReadOnlySwitch
                      label="Stop the pipeline on missing or failed data"
                      description="A research timeout or policy data hold records a blocking review task. Nothing is invented and no approval is offered."
                    />
                  </div>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {policy.fraudFailureCodes.map((code) => (
                      <Pill key={code} tone="danger">{code}</Pill>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {tab === 'access' && (
              <div className="space-y-4">
                <div>
                  <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text)]">Team and access management</h2>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">{data.workspace.authNote}</p>
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-[#3157D5] to-[#7c5cfc] text-[11px] font-bold text-white">OP</span>
                      <div>
                        <p className="text-xs font-semibold text-[var(--text)]">Ops Operator</p>
                        <p className="text-[10.5px] text-[var(--muted)]">{data.workspace.operator}</p>
                      </div>
                    </div>
                    <Pill tone="primary">Fixed demo operator</Pill>
                  </div>
                  <p className="mt-2.5 flex gap-2 text-[10.5px] leading-relaxed text-[var(--muted)]">
                    <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]" aria-hidden="true" />
                    There is no user table or individual role system in this single-tenant build. An optional shared-password
                    access gate can protect the workspace, but member invitations and role changes are not available. This
                    screen does not offer disabled controls that would pretend otherwise.
                  </p>
                </div>
                <div>
                  <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text)]">Notification preferences</h2>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
                    Notification preferences cannot be configured because no preference storage exists.
                  </p>
                </div>
                <EmptyState
                  icon={Bell}
                  title="Notification preferences are not implemented"
                  description="The bell panel in the top bar lists open approval tasks, blocking review tasks and outbox records that need reconciliation. These notifications are derived from stored records, not from saved email or push preferences."
                  compact
                />
              </div>
            )}
          </div>
        </section>

        <aside className="space-y-4 xl:col-span-4">
          <section className="panel overflow-hidden bg-gradient-to-br from-[#3157D5] to-[#1d3ba8] text-white">
            <div className="p-5">
              <span className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-white/15 text-white ring-1 ring-white/20">
                <ShieldCheck className="h-5 w-5" aria-hidden="true" />
              </span>
              <h2 className="mt-3 text-lg font-semibold tracking-tight">Policies are active</h2>
              <p className="mt-1.5 text-xs leading-relaxed text-white/80">
                The deterministic nine-rule policy kernel enforces every policy limit shown here. The kernel reads these
                constants directly; no UI toggle can change them in this build.
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link to="/decision" className="btn btn-sm bg-white text-[#1d3ba8] hover:bg-white/90">
                  Decision Center
                </Link>
                <Link to="/audit" className="btn btn-sm border border-white/25 bg-white/10 text-white hover:bg-white/20">
                  Audit trail
                </Link>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-px border-t border-white/15 bg-white/15 text-center">
              {[
                ['AI', 'Recommends'],
                ['Policy', 'Decides'],
                ['Human', 'Approves'],
              ].map(([title, text]) => (
                <div key={title} className="bg-[#2749b8] px-2 py-3">
                  <p className="text-[11px] font-semibold">{title}</p>
                  <p className="mt-0.5 text-[10px] text-white/75">{text}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="panel p-4 sm:p-5">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-[var(--warning)]" aria-hidden="true" />
              <h2 className="text-[13px] font-semibold text-[var(--text)]">What this page is</h2>
            </div>
            <ul className="mt-2.5 space-y-2 text-[11px] leading-relaxed text-[var(--muted)]">
              <li className="flex gap-2">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--success)]" aria-hidden="true" />
                <span>A read-only view of actual policy constants and stored workspace counts.</span>
              </li>
              <li className="flex gap-2">
                <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]" aria-hidden="true" />
                <span>Not an editable admin panel. No Save action exists because saving would not change the backend.</span>
              </li>
              <li className="flex gap-2">
                <Percent className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
                <span>
                  To change a limit, edit <span className="font-mono text-[10.5px]">src/domain/policy/config.ts</span> and redeploy.
                </span>
              </li>
            </ul>
          </section>

          <section className="panel p-4 sm:p-5">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
              <h2 className="text-[13px] font-semibold text-[var(--text)]">Quick facts</h2>
            </div>
            <dl className="mt-3 space-y-2 text-[11px]">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-[var(--muted)]">Operator</dt>
                <dd className="font-mono text-[10px] text-[var(--text)]">{data.workspace.operator}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-[var(--muted)]">Currency</dt>
                <dd className="text-[var(--text)]">{data.workspace.currency}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-[var(--muted)]">Model mode</dt>
                <dd className="text-[var(--text)]">{data.modelMode}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-[var(--muted)]">Open review tasks</dt>
                <dd className="text-[var(--text)]">{data.counts.openReviewTasks}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-[var(--muted)]">Approval grants</dt>
                <dd className="text-[var(--text)]">{data.counts.approvalGrants}</dd>
              </div>
            </dl>
            <div className="mt-3 flex items-center gap-2 border-t border-[var(--border)] pt-3 text-[10.5px] text-[var(--muted)]">
              <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Simulated billing: no real money moves.
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

function SettingsPending() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading settings">
      <div className="shimmer h-10 w-56 rounded-xl" />
      <div className="grid gap-4 xl:grid-cols-12">
        <div className="shimmer h-[520px] rounded-2xl xl:col-span-8" />
        <div className="shimmer h-[520px] rounded-2xl xl:col-span-4" />
      </div>
    </div>
  );
}

function SettingsError({ error }: { error: unknown }) {
  return (
    <div className="panel mx-auto max-w-xl p-6">
      <p className="label-caps text-[var(--critical)]">Failed to load settings</p>
      <h1 className="mt-2 text-lg font-semibold text-[var(--text)]">Settings could not be loaded</h1>
      <div className="mt-3">
        <ErrorNotice>{error instanceof Error ? error.message : String(error)}</ErrorNotice>
      </div>
    </div>
  );
}
