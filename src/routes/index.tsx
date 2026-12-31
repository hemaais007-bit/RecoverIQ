import { Link, createFileRoute } from '@tanstack/react-router';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowRight,
  BadgeCheck,
  Bot,
  CircleDollarSign,
  CreditCard,
  ListChecks,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  TriangleAlert,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { getDashboardFn } from '../server/workspace-functions.ts';
import type { DashboardData } from '../server/workspace.ts';
import { formatPaise } from '../domain/money.ts';
import { formatDateTime, formatMonth, humanize } from '../lib/format.ts';
import { EmptyState, ErrorNotice, PageHeader, Pill, PriorityPill, SectionCard, StatusPill } from '../components/ui.tsx';
import { ScenarioLauncher } from '../components/ScenarioLauncher.tsx';

export const Route = createFileRoute('/')({
  loader: async () => getDashboardFn(),
  pendingComponent: DashboardPending,
  errorComponent: DashboardError,
  component: OverviewPage,
});

const CHART = {
  primary: '#3157D5',
  blue: '#60A5FA',
  violet: '#7C5CFC',
  success: '#16A36A',
  warning: '#D97706',
  critical: '#DC4545',
  grid: '#E7EBF2',
  axis: '#758198',
};

const PERFORMANCE_COLORS: Record<string, string> = {
  recovered: CHART.success,
  externally_recovered: CHART.blue,
  already_paid: CHART.violet,
  no_action: CHART.warning,
  not_recovered: CHART.critical,
};

const STEP_LABEL: Record<string, string> = {
  research: 'Research dossier built',
  analysis: 'AI recommendation created',
  injection: 'Unsafe injection (demo)',
  execution: 'Action evaluated',
  verification_reread: 'Verifier reread evidence',
  verification_verdict: 'Verifier verdict',
  kernel: 'Policy kernel evaluated',
  safe_commit: 'Safe commit processed',
  dispatch: 'Dispatcher processed outbox',
  reconcile: 'Reconciliation checked',
  human_decision: 'Human decision recorded',
  case_closed: 'Case closed',
  case_held: 'Case held',
  seed: 'Seeded historical record',
};

function MetricCard({
  label,
  value,
  hint,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  hint: string;
  icon: LucideIcon;
  tone: 'danger' | 'success' | 'primary' | 'warning' | 'violet';
}) {
  const toneClass: Record<typeof tone, string> = {
    danger: 'bg-[var(--critical-soft)] text-[var(--critical)]',
    success: 'bg-[var(--success-soft)] text-[var(--success)]',
    primary: 'bg-[var(--primary-soft)] text-[var(--primary)]',
    warning: 'bg-[var(--warning-soft)] text-[var(--warning)]',
    violet: 'bg-[var(--violet-soft)] text-[var(--violet)]',
  };
  return (
    <div className="panel p-4 transition-shadow hover:shadow-[var(--shadow-float)]">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">{label}</p>
        <span className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${toneClass[tone]}`}>
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>
      </div>
      <p className="mt-2.5 text-[1.65rem] font-semibold leading-none tracking-[-0.03em] text-[var(--text)]">{value}</p>
      <p className="mt-2 text-[11px] leading-relaxed text-[var(--muted)]">{hint}</p>
    </div>
  );
}

function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ name?: string; value?: number; color?: string; dataKey?: string }>;
  label?: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="panel min-w-40 p-3 text-xs shadow-[var(--shadow-float)]">
      <p className="font-semibold text-[var(--text)]">{label ? formatMonth(label) : ''}</p>
      <div className="mt-1.5 space-y-1">
        {payload.map((item) => (
          <div key={item.dataKey ?? item.name} className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-[var(--muted)]">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: item.color }} />
              {item.name}
            </span>
            <span className="font-semibold text-[var(--text)]">
              {item.dataKey === 'closedCases' ? item.value : formatPaise(item.value ?? 0)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function PerformanceTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload?: { label?: string; count?: number } }>;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0]?.payload;
  return (
    <div className="panel p-3 text-xs shadow-[var(--shadow-float)]">
      <p className="font-semibold text-[var(--text)]">{item?.label}</p>
      <p className="mt-1 text-[var(--muted)]">{item?.count ?? 0} closed case(s)</p>
    </div>
  );
}

function OverviewPage() {
  const data = Route.useLoaderData();
  const { summary } = data;
  const recoveryRate = `${Math.round(summary.recoveryRate * 100)}%`;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Overview dashboard"
        title="Welcome back, Ops team"
        description="Your recovery workspace is monitoring failed subscription payments. AI recommends; deterministic policy decides; humans approve where required."
        actions={
          <>
            <Pill tone={data.modelMode === 'mock' ? 'warning' : data.modelMode === 'live' ? 'violet' : 'neutral'} title="MODEL_MODE for new scenario runs">
              Model: {data.modelMode}
            </Pill>
            {data.usingDevPglite && <Pill tone="primary">In-memory dev database</Pill>}
            <Link to="/queue" className="btn btn-primary btn-sm">
              <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
              Recovery queue
            </Link>
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <MetricCard
          label="Revenue at Risk"
          value={formatPaise(data.revenueAtRiskPaise)}
          hint={`${data.openInvoiceCount} open invoice${data.openInvoiceCount === 1 ? '' : 's'} in the database`}
          icon={TriangleAlert}
          tone="danger"
        />
        <MetricCard
          label="Revenue Recovered"
          value={formatPaise(summary.recoveredRevenuePaise)}
          hint={`${summary.byClassification.recovered} case${summary.byClassification.recovered === 1 ? '' : 's'} paid by a committed recovery retry`}
          icon={CircleDollarSign}
          tone="success"
        />
        <MetricCard
          label="Recovery Rate"
          value={recoveryRate}
          hint={`${summary.byClassification.recovered} recovered of ${summary.closedCases} closed case${summary.closedCases === 1 ? '' : 's'}`}
          icon={TrendingUp}
          tone="primary"
        />
        <MetricCard
          label="Failed Payments"
          value={String(data.failedPaymentCount)}
          hint="Failed payment attempts stored in the database"
          icon={CreditCard}
          tone="warning"
        />
        <MetricCard
          label="Pending Approvals"
          value={String(data.pendingApprovalCount)}
          hint={`${summary.awaitingReviewCases} case(s) awaiting review · ${summary.blockedCases} held`}
          icon={ShieldCheck}
          tone="violet"
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <SectionCard
          className="xl:col-span-2"
          title="Recovery trend"
          subtitle="Closed-case value by close month. Derived only from stored closed cases."
          action={
            <div className="flex items-center gap-3 text-[10px] text-[var(--muted)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: CHART.primary }} /> Recovered
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: CHART.blue }} /> External
              </span>
            </div>
          }
        >
          {data.trend.length === 0 ? (
            <EmptyState
              icon={TrendingUp}
              title="No closed cases yet"
              description="Run a scenario, commit approved actions and advance the clock. The trend will be drawn from the stored close records."
              compact
            />
          ) : (
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data.trend} margin={{ top: 8, right: 10, left: -12, bottom: 0 }}>
                  <defs>
                    <linearGradient id="recoveredFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={CHART.primary} stopOpacity={0.26} />
                      <stop offset="100%" stopColor={CHART.primary} stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="externalFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={CHART.blue} stopOpacity={0.22} />
                      <stop offset="100%" stopColor={CHART.blue} stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke={CHART.grid} strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="month"
                    tickFormatter={formatMonth}
                    tick={{ fontSize: 11, fill: CHART.axis }}
                    axisLine={{ stroke: CHART.grid }}
                    tickLine={false}
                    padding={{ left: 12, right: 12 }}
                  />
                  <YAxis
                    tickFormatter={(value: number) => `₹${Math.round(value / 100).toLocaleString('en-IN')}`}
                    tick={{ fontSize: 11, fill: CHART.axis }}
                    axisLine={false}
                    tickLine={false}
                    width={64}
                  />
                  <Tooltip content={<ChartTooltip />} cursor={{ stroke: CHART.grid }} />
                  <Area
                    type="monotone"
                    dataKey="recoveredPaise"
                    name="Recovered"
                    stroke={CHART.primary}
                    strokeWidth={2.4}
                    fill="url(#recoveredFill)"
                    activeDot={{ r: 4, strokeWidth: 2, stroke: '#fff' }}
                  />
                  <Area
                    type="monotone"
                    dataKey="externallyRecoveredPaise"
                    name="Externally recovered"
                    stroke={CHART.blue}
                    strokeWidth={2}
                    fill="url(#externalFill)"
                    activeDot={{ r: 4, strokeWidth: 2, stroke: '#fff' }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </SectionCard>

        <SectionCard
          title="Recovery performance"
          subtitle="Closed cases by stored recovery classification."
        >
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.performance} layout="vertical" margin={{ top: 4, right: 22, left: 4, bottom: 0 }}>
                <CartesianGrid stroke={CHART.grid} strokeDasharray="3 3" horizontal={false} />
                <XAxis
                  type="number"
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: CHART.axis }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  type="category"
                  dataKey="label"
                  width={112}
                  tick={{ fontSize: 10.5, fill: CHART.axis }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip content={<PerformanceTooltip />} cursor={{ fill: 'rgba(49,87,213,0.05)' }} />
                <Bar dataKey="count" radius={[0, 6, 6, 0]} barSize={16}>
                  {data.performance.map((entry) => (
                    <Cell key={entry.key} fill={PERFORMANCE_COLORS[entry.key] ?? CHART.primary} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="mt-2 text-[10px] leading-relaxed text-[var(--muted)]">
            Already-paid cases are excluded from the recovery rate. Externally recovered value is reported separately.
          </p>
        </SectionCard>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <SectionCard
          className="xl:col-span-2"
          title="Priority recovery cases"
          subtitle="Open or held cases, ordered by derived priority and invoice value."
          action={
            <Link to="/queue" className="btn btn-ghost btn-sm">
              View full queue <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
          bodyClassName="!px-0 !py-0"
        >
          {data.priorityCases.length === 0 ? (
            <div className="p-4 sm:p-5">
              <EmptyState
                icon={BadgeCheck}
                title="No active cases"
                description="All stored cases are closed. Run a demo scenario below to create a new case."
                compact
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--surface-3)] text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">
                    <th className="px-4 py-2.5 sm:px-5">Customer</th>
                    <th className="px-3 py-2.5">Invoice</th>
                    <th className="px-3 py-2.5 text-right">Amount</th>
                    <th className="px-3 py-2.5">Priority</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right sm:px-5">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {data.priorityCases.map((item) => (
                    <tr key={item.id} className="hover-row">
                      <td className="px-4 py-3 sm:px-5">
                        <Link
                          to="/cases/$caseId"
                          params={{ caseId: item.id }}
                          className="text-xs font-semibold text-[var(--text)] hover:text-[var(--primary)]"
                        >
                          {item.customerName}
                        </Link>
                        <p className="mt-0.5 truncate text-[10px] text-[var(--muted)]">{item.invoiceDescription}</p>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 font-mono text-[10.5px] text-[var(--muted)]">{item.invoiceId}</td>
                      <td className="whitespace-nowrap px-3 py-3 text-right text-xs font-semibold text-[var(--text)]">
                        {formatPaise(item.amountPaise)}
                      </td>
                      <td className="px-3 py-3">
                        <PriorityPill priority={item.priority} />
                        <p className="mt-1 max-w-[170px] text-[10px] leading-snug text-[var(--muted)]">{item.priorityBasis}</p>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3">
                        <StatusPill status={item.status} />
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right sm:px-5">
                        <Link
                          to="/cases/$caseId"
                          params={{ caseId: item.id }}
                          className="btn btn-secondary btn-sm"
                        >
                          Review
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>

        <SectionCard title="Recent activity" subtitle="Latest persisted trace records from the pipeline.">
          {data.recentActivity.length === 0 ? (
            <EmptyState icon={Workflow} title="No activity recorded" description="Run a scenario to create trace records." compact />
          ) : (
            <ul className="space-y-2.5">
              {data.recentActivity.map((item) => (
                <li key={item.id} className="flex gap-2.5">
                  <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--primary-soft)] text-[var(--primary)]">
                    <Workflow className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium leading-snug text-[var(--text)]">
                      {STEP_LABEL[item.step] ?? humanize(item.step)}
                    </p>
                    <p className="mt-0.5 truncate text-[10.5px] text-[var(--muted)]">
                      {item.customerName} · {humanize(item.actor)} · {formatDateTime(item.createdAt)}
                    </p>
                    {item.reason && <p className="mt-0.5 line-clamp-2 text-[10.5px] leading-relaxed text-[var(--muted)]">{item.reason}</p>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <SectionCard
          className="lg:col-span-2"
          title="AI operational insights"
          subtitle="Rule-based summary of current database records. This is not a model output or a forecast."
          action={<Pill tone="violet">Derived insights</Pill>}
        >
          <div className="grid gap-3 md:grid-cols-3">
            {data.insights.map((insight) => (
              <div key={insight.title} className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3.5">
                <span
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-lg ${
                    insight.tone === 'warn'
                      ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                      : insight.tone === 'good'
                        ? 'bg-[var(--success-soft)] text-[var(--success)]'
                        : 'bg-[var(--primary-soft)] text-[var(--primary)]'
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <p className="mt-2 text-xs font-semibold leading-snug text-[var(--text)]">{insight.title}</p>
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">{insight.detail}</p>
              </div>
            ))}
          </div>
        </SectionCard>

        <section className="panel overflow-hidden bg-gradient-to-br from-[#0B1020] to-[#162036] text-[#F8FAFC]">
          <div className="p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.09em] text-[#A8B9D5]">
                <Bot className="h-3.5 w-3.5 text-[#60A5FA]" aria-hidden="true" /> Agent workspace
              </span>
              <span className="pill border-[#293750] bg-[#1B2740] text-[#A8B9D5]">{data.activeCaseCount} active case(s)</span>
            </div>
            <h2 className="mt-3 text-lg font-semibold tracking-tight">AI recommends. Deterministic code decides.</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[#A8B9D5]">
              The dark workspace shows the six-stage control flow from stored case records. Animation is decorative; it
              does not mean a model is running.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link to="/agent" className="btn btn-sm bg-[#60A5FA] text-[#08101F] hover:bg-[#7db6fb]">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Open AI Agent Workspace
              </Link>
              <Link to="/approvals" className="btn btn-sm border-[#293750] bg-[#1B2740] text-[#F8FAFC] hover:bg-[#243453]">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {data.pendingApprovalCount} pending approval(s)
              </Link>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-px border-t border-[#293750] bg-[#293750] text-center">
            {[
              ['AI', 'Recommends'],
              ['Policy', 'Decides'],
              ['Human', 'Approves'],
            ].map(([title, text]) => (
              <div key={title} className="bg-[#121A2B] px-2 py-3">
                <p className="text-[11px] font-semibold text-[#60A5FA]">{title}</p>
                <p className="mt-0.5 text-[10px] text-[#A8B9D5]">{text}</p>
              </div>
            ))}
          </div>
        </section>
      </div>

      <ScenarioLauncher modelMode={data.modelMode} />
    </div>
  );
}

function DashboardPending() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading dashboard">
      <div className="shimmer h-10 w-64 rounded-xl" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {Array.from({ length: 5 }).map((_, index) => (
          <div key={index} className="shimmer h-28 rounded-2xl" />
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="shimmer h-80 rounded-2xl xl:col-span-2" />
        <div className="shimmer h-80 rounded-2xl" />
      </div>
    </div>
  );
}

function DashboardError({ error }: { error: unknown }) {
  return (
    <div className="panel mx-auto max-w-xl p-6">
      <p className="label-caps text-[var(--critical)]">Failed to load overview</p>
      <h1 className="mt-2 text-lg font-semibold text-[var(--text)]">The dashboard could not be loaded</h1>
      <div className="mt-3">
        <ErrorNotice>{error instanceof Error ? error.message : String(error)}</ErrorNotice>
      </div>
    </div>
  );
}
