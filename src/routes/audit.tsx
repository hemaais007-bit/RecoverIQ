import { useMemo, useState } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ScrollText,
  Search,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { getAuditFn } from '../server/workspace-functions.ts';
import type { AuditRow } from '../server/workspace.ts';
import { formatDateTime, humanize } from '../lib/format.ts';
import { EmptyState, ErrorNotice, PageHeader, Pill, SectionCard, StatusPill } from '../components/ui.tsx';

export const Route = createFileRoute('/audit')({
  loader: async () => getAuditFn(),
  pendingComponent: AuditPending,
  errorComponent: AuditError,
  component: AuditPage,
});

const PAGE_SIZE = 12;

function matchesCategory(row: AuditRow, category: string): boolean {
  const event = row.event.toLowerCase();
  const actor = row.actor.toLowerCase();
  const status = row.status.toLowerCase();
  switch (category) {
    case 'ai':
      return actor === 'grok' || actor === 'mock' || event.includes('research') || event.includes('analysis') || event.includes('injection');
    case 'policy':
      return actor === 'kernel' || actor === 'verifier' || event.includes('kernel') || event.includes('verification') || event.includes('policy');
    case 'human':
      return actor === 'human' || event.includes('approval') || event.includes('human');
    case 'execution':
      return actor === 'dispatcher' || event.includes('safe commit') || event.includes('dispatch') || event.includes('reconcile') || event.includes('execution');
    case 'failure':
      return status.includes('reject') || status.includes('held') || status.includes('fail') || status.includes('block') || status.includes('cancel');
    default:
      return true;
  }
}

function actorTone(actor: string): 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'violet' | 'cyan' {
  switch (actor.toLowerCase()) {
    case 'human':
      return 'primary';
    case 'kernel':
      return 'success';
    case 'verifier':
      return 'cyan';
    case 'grok':
    case 'mock':
      return 'violet';
    case 'dispatcher':
      return 'warning';
    case 'seed':
    case 'code':
      return 'neutral';
    default:
      return 'neutral';
  }
}

function AuditPage() {
  const data = Route.useLoaderData();
  const [query, setQuery] = useState('');
  const [actor, setActor] = useState('all');
  const [category, setCategory] = useState('all');
  const [page, setPage] = useState(1);

  const actors = useMemo(() => [...new Set(data.rows.map((row) => row.actor))].sort(), [data.rows]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return data.rows.filter((row) => {
      if (!matchesCategory(row, category)) return false;
      if (actor !== 'all' && row.actor !== actor) return false;
      if (needle) {
        const haystack = `${row.event} ${row.actor} ${row.action} ${row.status} ${row.referenceId} ${row.customerName} ${row.caseId} ${row.invoiceId} ${row.reason ?? ''}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
  }, [data.rows, query, actor, category]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * PAGE_SIZE;
  const pageRows = filtered.slice(start, start + PAGE_SIZE);
  const hasFilters = query.trim() !== '' || actor !== 'all' || category !== 'all';

  const aiCount = data.rows.filter((row) => matchesCategory(row, 'ai')).length;
  const policyCount = data.rows.filter((row) => matchesCategory(row, 'policy')).length;
  const humanCount = data.rows.filter((row) => matchesCategory(row, 'human')).length;
  const failureCount = data.rows.filter((row) => matchesCategory(row, 'failure')).length;

  function setFilter(setter: (value: string) => void, value: string) {
    setter(value);
    setPage(1);
  }

  function clearFilters() {
    setQuery('');
    setActor('all');
    setCategory('all');
    setPage(1);
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Audit Trail"
        title="Audit Trail"
        description="A transparent, timestamped record of stored pipeline events and human approval grants. Every row comes from a persisted trace or approval record."
        actions={<Pill tone="primary">{data.rows.length} persisted event(s)</Pill>}
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'AI & research events', value: aiCount, hint: 'Model recommendations and research steps', icon: Sparkles, tone: 'violet' },
          { label: 'Policy & verifier events', value: policyCount, hint: 'Deterministic checks and verifier decisions', icon: ShieldCheck, tone: 'success' },
          { label: 'Human decisions', value: humanCount, hint: 'Human decision traces and approval grants', icon: UserCheck, tone: 'primary' },
          { label: 'Held / rejected / failed', value: failureCount, hint: 'Events whose stored status is not a pass', icon: CircleAlert, tone: 'danger' },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <div key={item.label} className="panel flex items-center justify-between gap-3 p-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">{item.label}</p>
                <p className="mt-1.5 text-2xl font-semibold leading-none tracking-[-0.03em] text-[var(--text)]">{item.value}</p>
                <p className="mt-1.5 text-[10.5px] text-[var(--muted)]">{item.hint}</p>
              </div>
              <span
                className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                  item.tone === 'violet'
                    ? 'bg-[var(--violet-soft)] text-[var(--violet)]'
                    : item.tone === 'success'
                      ? 'bg-[var(--success-soft)] text-[var(--success)]'
                      : item.tone === 'danger'
                        ? 'bg-[var(--critical-soft)] text-[var(--critical)]'
                        : 'bg-[var(--primary-soft)] text-[var(--primary)]'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
          );
        })}
      </div>

      <SectionCard title="Complete history of actions and decisions" subtitle="Stored agent_traces rows plus approval grants, ordered newest first." bodyClassName="!px-0 !py-0">
        <div className="flex flex-col gap-2 border-b border-[var(--border)] px-4 py-3.5 sm:px-5 lg:flex-row lg:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle)]" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setFilter(setQuery, event.target.value)}
              placeholder="Search event, actor, reference, customer, case…"
              aria-label="Search audit trail"
              className="input !pl-8"
            />
          </div>
          <div className="grid grid-cols-2 gap-2 lg:flex">
            <select aria-label="Filter audit event category" className="select" value={category} onChange={(event) => setFilter(setCategory, event.target.value)}>
              <option value="all">All event types</option>
              <option value="ai">AI &amp; research</option>
              <option value="policy">Policy &amp; verifier</option>
              <option value="human">Human approval</option>
              <option value="execution">Execution &amp; reconciliation</option>
              <option value="failure">Held / rejected / failed</option>
            </select>
            <select aria-label="Filter audit actor" className="select" value={actor} onChange={(event) => setFilter(setActor, event.target.value)}>
              <option value="all">All actors</option>
              {actors.map((value) => (
                <option key={value} value={value}>
                  {humanize(value)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface-3)] px-4 py-2 sm:px-5">
          <p className="text-[10.5px] text-[var(--muted)]">
            Showing {filtered.length === 0 ? 0 : start + 1}–{Math.min(start + PAGE_SIZE, filtered.length)} of {filtered.length} event(s).
            {hasFilters ? ' Filters are active.' : ' No filters are active.'}
          </p>
          {hasFilters && (
            <button type="button" onClick={clearFilters} className="btn btn-ghost btn-sm">
              Clear filters
            </button>
          )}
        </div>

        {pageRows.length === 0 ? (
          <div className="p-4 sm:p-5">
            <EmptyState
              icon={ScrollText}
              title={data.rows.length === 0 ? 'No audit events stored' : 'No events match these filters'}
              description={
                data.rows.length === 0
                  ? 'Run a demo scenario. The pipeline writes trace records for research, recommendations, policy checks, execution and close.'
                  : 'Change the search, actor or event type to see stored audit records.'
              }
              action={hasFilters ? <button type="button" onClick={clearFilters} className="btn btn-secondary btn-sm">Clear filters</button> : undefined}
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-left">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--surface-3)] text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">
                  <th className="px-4 py-2.5 sm:px-5">Time</th>
                  <th className="px-3 py-2.5">Event</th>
                  <th className="px-3 py-2.5">Actor</th>
                  <th className="px-3 py-2.5">Action</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Reference ID</th>
                  <th className="px-4 py-2.5 sm:px-5">Customer / case</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {pageRows.map((row) => (
                  <tr key={row.id} className="hover-row">
                    <td className="whitespace-nowrap px-4 py-3 align-top align-top font-mono text-[10px] text-[var(--muted)] sm:px-5">
                      {formatDateTime(row.at)}
                      {row.durationMs !== null && <p className="mt-0.5 text-[9.5px] text-[var(--subtle)]">{row.durationMs} ms</p>}
                    </td>
                    <td className="px-3 py-3 align-top">
                      <p className="text-xs font-semibold capitalize text-[var(--text)]">{humanize(row.event)}</p>
                      {row.reason && <p className="mt-1 max-w-[330px] text-[10.5px] leading-relaxed text-[var(--muted)]">{row.reason}</p>}
                    </td>
                    <td className="px-3 py-3 align-top">
                      <Pill tone={actorTone(row.actor)}>{humanize(row.actor)}</Pill>
                    </td>
                    <td className="px-3 py-3 align-top text-[11px] text-[var(--text)]">{row.action}</td>
                    <td className="whitespace-nowrap px-3 py-3 align-top">
                      {row.status === '—' ? (
                        <span className="text-[11px] text-[var(--subtle)]">—</span>
                      ) : (
                        <StatusPill status={row.status} label={humanize(row.status)} />
                      )}
                    </td>
                    <td className="px-3 py-3 align-top">
                      <span className="font-mono text-[10px] text-[var(--text)]">{row.referenceId}</span>
                    </td>
                    <td className="px-4 py-3 align-top sm:px-5">
                      <p className="text-xs font-medium text-[var(--text)]">{row.customerName}</p>
                      <Link to="/cases/$caseId" params={{ caseId: row.caseId }} className="mt-0.5 inline-flex items-center gap-1 font-mono text-[9.5px] text-[var(--primary)] hover:underline">
                        {row.caseId} <ArrowUpRight className="h-2.5 w-2.5" aria-hidden="true" />
                      </Link>
                      <p className="mt-0.5 font-mono text-[9.5px] text-[var(--muted)]">{row.invoiceId}</p>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {filtered.length > PAGE_SIZE && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] px-4 py-3 sm:px-5">
            <p className="text-[11px] text-[var(--muted)]">
              Page {safePage} of {totalPages}
            </p>
            <div className="flex items-center gap-1.5">
              <button type="button" onClick={() => setPage(Math.max(1, safePage - 1))} disabled={safePage <= 1} className="btn btn-secondary btn-sm">
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" /> Previous
              </button>
              <button type="button" onClick={() => setPage(Math.min(totalPages, safePage + 1))} disabled={safePage >= totalPages} className="btn btn-secondary btn-sm">
                Next <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </SectionCard>

      <div className="panel flex flex-col gap-2.5 p-4 sm:flex-row sm:items-start sm:p-5">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--success)]" aria-hidden="true" />
        <p className="text-[11px] leading-relaxed text-[var(--muted)]">
          <span className="font-semibold text-[var(--text)]">No synthetic audit rows.</span> This page reads stored
          <span className="font-mono"> agent_traces </span>and<span className="font-mono"> approvals </span>rows. Timestamps
          use the simulated clock in UTC. Durations are measured wall-clock values recorded by the pipeline.
        </p>
      </div>
    </div>
  );
}

function AuditPending() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading audit trail">
      <div className="shimmer h-10 w-56 rounded-xl" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="shimmer h-24 rounded-2xl" />
        ))}
      </div>
      <div className="shimmer h-96 rounded-2xl" />
    </div>
  );
}

function AuditError({ error }: { error: unknown }) {
  return (
    <div className="panel mx-auto max-w-xl p-6">
      <p className="label-caps text-[var(--critical)]">Failed to load audit trail</p>
      <h1 className="mt-2 text-lg font-semibold text-[var(--text)]">The audit trail could not be loaded</h1>
      <div className="mt-3">
        <ErrorNotice>{error instanceof Error ? error.message : String(error)}</ErrorNotice>
      </div>
    </div>
  );
}
