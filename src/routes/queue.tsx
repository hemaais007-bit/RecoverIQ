import { Fragment, useMemo, useState } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import {
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ListChecks,
  RotateCcw,
  Search,
  SlidersHorizontal,
  TriangleAlert,
} from 'lucide-react';
import { getDashboardFn } from '../server/workspace-functions.ts';
import type { WorkspaceCase } from '../server/workspace.ts';
import { formatPaise } from '../domain/money.ts';
import { closeReasonLabel, scenarioLabel } from '../domain/labels.ts';
import { formatDateTime, humanize } from '../lib/format.ts';
import { EmptyState, ErrorNotice, PageHeader, Pill, PriorityPill, SectionCard, StatusPill } from '../components/ui.tsx';

export const Route = createFileRoute('/queue')({
  loader: async () => getDashboardFn(),
  pendingComponent: QueuePending,
  errorComponent: QueueError,
  component: QueuePage,
});

type SortKey = 'priority' | 'amount_desc' | 'newest' | 'customer';

const PAGE_SIZE = 8;

function QueuePage() {
  const data = Route.useLoaderData();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [priority, setPriority] = useState('all');
  const [reason, setReason] = useState('all');
  const [sort, setSort] = useState<SortKey>('priority');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string | null>(null);

  const failureCodes = useMemo(
    () => [...new Set(data.cases.map((item) => item.latestFailureCode).filter((value): value is string => Boolean(value)))].sort(),
    [data.cases],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = data.cases.filter((item) => {
      if (needle) {
        const haystack = `${item.customerName} ${item.customerEmail} ${item.id} ${item.invoiceId} ${item.invoiceDescription} ${item.scenarioKey ?? ''}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      if (status !== 'all' && item.status !== status) return false;
      if (priority !== 'all' && item.priority !== priority) return false;
      if (reason !== 'all' && item.latestFailureCode !== reason) return false;
      return true;
    });
    const rank = { high: 0, medium: 1, low: 2 } as const;
    return [...list].sort((a, b) => {
      switch (sort) {
        case 'amount_desc':
          return b.amountPaise - a.amountPaise;
        case 'newest':
          return b.createdAt.localeCompare(a.createdAt);
        case 'customer':
          return a.customerName.localeCompare(b.customerName);
        case 'priority':
        default:
          return rank[a.priority] - rank[b.priority] || b.amountPaise - a.amountPaise || b.createdAt.localeCompare(a.createdAt);
      }
    });
  }, [data.cases, query, status, priority, reason, sort]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIndex = (safePage - 1) * PAGE_SIZE;
  const pageRows = filtered.slice(startIndex, startIndex + PAGE_SIZE);

  function updateFilter<T extends string>(setter: (value: T) => void, value: T) {
    setter(value);
    setPage(1);
    setExpanded(null);
  }

  function resetFilters() {
    setQuery('');
    setStatus('all');
    setPriority('all');
    setReason('all');
    setSort('priority');
    setPage(1);
    setExpanded(null);
  }

  const hasActiveFilters = query.trim() !== '' || status !== 'all' || priority !== 'all' || reason !== 'all' || sort !== 'priority';

  const highCount = data.cases.filter((item) => item.priority === 'high').length;
  const awaitingCount = data.cases.filter((item) => item.status === 'awaiting_review').length;
  const heldCount = data.cases.filter((item) => item.status === 'held' || item.hasNeedsReconciliation).length;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Recovery queue"
        title="Recovery Queue"
        description="Manage failed payments and track recovery progress. Search, filter, sort and expand a case to inspect its stored failure reason and next retry."
        actions={
          <>
            <Link to="/" className="btn btn-secondary btn-sm">
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Run a scenario
            </Link>
            <Link to="/approvals" className="btn btn-primary btn-sm">
              <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
              Approvals
            </Link>
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'All cases', value: data.cases.length, hint: 'Stored recovery cases', tone: 'primary' as const, icon: ListChecks },
          { label: 'High priority', value: highCount, hint: 'Approval, hold or high value', tone: 'danger' as const, icon: TriangleAlert },
          { label: 'Awaiting review', value: awaitingCount, hint: 'Human decision required', tone: 'warning' as const, icon: SlidersHorizontal },
          { label: 'Held / reconcile', value: heldCount, hint: 'Pipeline blocked or needs reconciliation', tone: 'violet' as const, icon: RotateCcw },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <div key={item.label} className="panel flex items-center justify-between gap-3 p-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">{item.label}</p>
                <p className="mt-1.5 text-2xl font-semibold leading-none tracking-[-0.03em] text-[var(--text)]">{item.value}</p>
                <p className="mt-1.5 text-[11px] text-[var(--muted)]">{item.hint}</p>
              </div>
              <span
                className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                  item.tone === 'danger'
                    ? 'bg-[var(--critical-soft)] text-[var(--critical)]'
                    : item.tone === 'warning'
                      ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                      : item.tone === 'violet'
                        ? 'bg-[var(--violet-soft)] text-[var(--violet)]'
                        : 'bg-[var(--primary-soft)] text-[var(--primary)]'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
          );
        })}
      </div>

      <SectionCard title="All recovery cases" subtitle="Rows come from stored cases, invoices and payments. Priority is a derived signal, not a stored field." bodyClassName="!px-0 !py-0">
        <div className="flex flex-col gap-3 border-b border-[var(--border)] px-4 py-4 sm:px-5">
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--subtle)]" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(event) => updateFilter(setQuery, event.target.value)}
                placeholder="Search customer, email, case ID, invoice…"
                aria-label="Search recovery cases"
                className="input !pl-9"
              />
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:flex">
              <select aria-label="Filter by status" className="select" value={status} onChange={(event) => updateFilter(setStatus, event.target.value)}>
                <option value="all">All statuses</option>
                <option value="open">Open</option>
                <option value="awaiting_review">Awaiting review</option>
                <option value="held">Held</option>
                <option value="closed">Closed</option>
              </select>
              <select aria-label="Filter by priority" className="select" value={priority} onChange={(event) => updateFilter(setPriority, event.target.value)}>
                <option value="all">All priorities</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
              <select aria-label="Filter by failure reason" className="select" value={reason} onChange={(event) => updateFilter(setReason, event.target.value)}>
                <option value="all">All failure reasons</option>
                {failureCodes.map((code) => (
                  <option key={code} value={code}>
                    {humanize(code)}
                  </option>
                ))}
              </select>
              <select aria-label="Sort cases" className="select" value={sort} onChange={(event) => updateFilter<SortKey>(setSort, event.target.value as SortKey)}>
                <option value="priority">Sort: Priority</option>
                <option value="amount_desc">Sort: Amount high to low</option>
                <option value="newest">Sort: Newest first</option>
                <option value="customer">Sort: Customer A–Z</option>
              </select>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-[var(--muted)]">
              Showing {filtered.length === 0 ? 0 : startIndex + 1}–{Math.min(startIndex + PAGE_SIZE, filtered.length)} of {filtered.length} case
              {filtered.length === 1 ? '' : 's'}
              {hasActiveFilters ? ' after filters' : ''}.
            </p>
            {hasActiveFilters && (
              <button type="button" onClick={resetFilters} className="btn btn-ghost btn-sm">
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Clear filters
              </button>
            )}
          </div>
        </div>

        {pageRows.length === 0 ? (
          <div className="p-4 sm:p-5">
            <EmptyState
              icon={ListChecks}
              title={data.cases.length === 0 ? 'No cases yet' : 'No cases match these filters'}
              description={
                data.cases.length === 0
                  ? 'Run a demo scenario from the Overview dashboard. New cases will appear here from the database.'
                  : 'Change or clear the current search and filters to see stored cases.'
              }
              action={
                data.cases.length === 0 ? (
                  <Link to="/" className="btn btn-primary btn-sm">
                    Open scenario launcher
                  </Link>
                ) : (
                  <button type="button" onClick={resetFilters} className="btn btn-secondary btn-sm">
                    Clear filters
                  </button>
                )
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-left">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--surface-3)] text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">
                  <th className="w-10 px-4 py-2.5 sm:px-5">
                    <span className="sr-only">Expand</span>
                  </th>
                  <th className="px-3 py-2.5">Customer</th>
                  <th className="px-3 py-2.5">Invoice ID</th>
                  <th className="px-3 py-2.5 text-right">Failed amount</th>
                  <th className="px-3 py-2.5">Failure reason</th>
                  <th className="px-3 py-2.5">Priority</th>
                  <th className="px-3 py-2.5">Recovery status</th>
                  <th className="px-3 py-2.5">Next retry</th>
                  <th className="px-4 py-2.5 text-right sm:px-5">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {pageRows.map((item) => {
                  const isExpanded = expanded === item.id;
                  return (
                    <Fragment key={item.id}>
                      <tr className={`hover-row ${isExpanded ? 'bg-[var(--surface-3)]' : ''}`}>
                        <td className="px-4 py-3 align-top sm:px-5">
                          <button
                            type="button"
                            onClick={() => setExpanded(isExpanded ? null : item.id)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] transition-colors hover:text-[var(--text)]"
                            aria-label={isExpanded ? `Collapse case ${item.id}` : `Expand case ${item.id}`}
                            aria-expanded={isExpanded}
                          >
                            {isExpanded ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
                          </button>
                        </td>
                        <td className="px-3 py-3 align-top">
                          <Link to="/cases/$caseId" params={{ caseId: item.id }} className="text-xs font-semibold text-[var(--text)] hover:text-[var(--primary)]">
                            {item.customerName}
                          </Link>
                          <p className="mt-0.5 text-[10.5px] text-[var(--muted)]">{item.customerEmail}</p>
                        </td>
                        <td className="px-3 py-3 align-top">
                          <p className="font-mono text-[10.5px] text-[var(--text)]">{item.invoiceId}</p>
                          <p className="mt-0.5 max-w-[180px] truncate text-[10px] text-[var(--muted)]">{item.invoiceDescription}</p>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right align-top text-xs font-semibold text-[var(--text)]">
                          {formatPaise(item.amountPaise)}
                        </td>
                        <td className="px-3 py-3 align-top">
                          {item.latestFailureCode ? (
                            <>
                              <Pill tone="danger">{humanize(item.latestFailureCode)}</Pill>
                              {item.latestFailureMessage && <p className="mt-1 max-w-[170px] text-[10px] leading-snug text-[var(--muted)]">{item.latestFailureMessage}</p>}
                            </>
                          ) : (
                            <span className="text-[11px] text-[var(--subtle)]">No failed payment</span>
                          )}
                        </td>
                        <td className="px-3 py-3 align-top">
                          <PriorityPill priority={item.priority} />
                          <p className="mt-1 max-w-[150px] text-[10px] leading-snug text-[var(--muted)]">{item.priorityBasis}</p>
                        </td>
                        <td className="px-3 py-3 align-top">
                          <StatusPill status={item.status} />
                          {item.closeReason && <p className="mt-1 text-[10px] text-[var(--muted)]">{closeReasonLabel(item.closeReason)}</p>}
                          {item.openApprovalTaskCount > 0 && (
                            <p className="mt-1 text-[10px] font-medium text-[var(--warning)]">{item.openApprovalTaskCount} approval waiting</p>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 align-top text-[10.5px] text-[var(--muted)]">
                          {item.nextRetryAt ? formatDateTime(item.nextRetryAt) : 'Not scheduled'}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right align-top sm:px-5">
                          <Link to="/cases/$caseId" params={{ caseId: item.id }} className="btn btn-secondary btn-sm">
                            View <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                          </Link>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-[var(--surface-3)]">
                          <td colSpan={9} className="border-t border-[var(--border)] px-4 py-4 sm:px-5">
                            <div className="grid gap-3 lg:grid-cols-4">
                              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 lg:col-span-2">
                                <p className="label-caps">Case details</p>
                                <dl className="mt-2 grid gap-x-4 gap-y-2 text-[11px] sm:grid-cols-2">
                                  <div>
                                    <dt className="text-[var(--muted)]">Case ID</dt>
                                    <dd className="mt-0.5 font-mono text-[var(--text)]">{item.id}</dd>
                                  </div>
                                  <div>
                                    <dt className="text-[var(--muted)]">Scenario</dt>
                                    <dd className="mt-0.5 text-[var(--text)]">{scenarioLabel(item.scenarioKey)}</dd>
                                  </div>
                                  <div>
                                    <dt className="text-[var(--muted)]">Created</dt>
                                    <dd className="mt-0.5 text-[var(--text)]">{formatDateTime(item.createdAt)}</dd>
                                  </div>
                                  <div>
                                    <dt className="text-[var(--muted)]">Latest policy outcome</dt>
                                    <dd className="mt-0.5 text-[var(--text)]">{item.latestOutcome ? humanize(item.latestOutcome) : 'Not evaluated yet'}</dd>
                                  </div>
                                  <div>
                                    <dt className="text-[var(--muted)]">Actions</dt>
                                    <dd className="mt-0.5 text-[var(--text)]">
                                      {item.actionCount} proposed · {item.approvedCount} approved · {item.rejectedCount} rejected
                                    </dd>
                                  </div>
                                  <div>
                                    <dt className="text-[var(--muted)]">Open tasks</dt>
                                    <dd className="mt-0.5 text-[var(--text)]">{item.openTaskCount}</dd>
                                  </div>
                                </dl>
                                {item.injectedUnsafe && (
                                  <p className="mt-2 rounded-lg border border-[color-mix(in_srgb,var(--critical)_25%,transparent)] bg-[var(--critical-soft)] px-2.5 py-1.5 text-[10.5px] text-[var(--critical)]">
                                    Unsafe injection was enabled for this demo case.
                                  </p>
                                )}
                              </div>
                              <div className="flex flex-col gap-2">
                                <Link to="/decision" search={{ case: item.id }} className="btn btn-secondary btn-sm justify-between">
                                  Open Decision Center <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                                </Link>
                                <Link to="/agent" search={{ case: item.id }} className="btn btn-secondary btn-sm justify-between">
                                  Inspect in AI workspace <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                                </Link>
                                {item.openApprovalTaskCount > 0 && (
                                  <Link to="/approvals" className="btn btn-primary btn-sm justify-between">
                                    Go to approvals <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                                  </Link>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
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
              <button type="button" onClick={() => setPage((current) => Math.max(1, Math.min(current, totalPages) - 1))} disabled={safePage <= 1} className="btn btn-secondary btn-sm">
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" /> Previous
              </button>
              {Array.from({ length: totalPages }).map((_, index) => {
                const number = index + 1;
                return (
                  <button
                    key={number}
                    type="button"
                    onClick={() => setPage(number)}
                    aria-current={number === safePage ? 'page' : undefined}
                    className={`inline-flex h-7 min-w-7 items-center justify-center rounded-lg px-2 text-[11px] font-semibold transition-colors ${
                      number === safePage ? 'bg-[var(--primary)] text-[var(--primary-contrast)]' : 'text-[var(--muted)] hover:bg-[var(--surface-2)]'
                    }`}
                  >
                    {number}
                  </button>
                );
              })}
              <button type="button" onClick={() => setPage((current) => Math.min(totalPages, safePage + 1))} disabled={safePage >= totalPages} className="btn btn-secondary btn-sm">
                Next <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </SectionCard>
    </div>
  );
}

function QueuePending() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading recovery queue">
      <div className="shimmer h-10 w-64 rounded-xl" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="shimmer h-24 rounded-2xl" />
        ))}
      </div>
      <div className="shimmer h-96 rounded-2xl" />
    </div>
  );
}

function QueueError({ error }: { error: unknown }) {
  return (
    <div className="panel mx-auto max-w-xl p-6">
      <p className="label-caps text-[var(--critical)]">Failed to load queue</p>
      <h1 className="mt-2 text-lg font-semibold text-[var(--text)]">The recovery queue could not be loaded</h1>
      <div className="mt-3">
        <ErrorNotice>{error instanceof Error ? error.message : String(error)}</ErrorNotice>
      </div>
    </div>
  );
}
