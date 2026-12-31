import { useMemo, useState } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import {
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  CreditCard,
  RotateCcw,
  Search,
  XCircle,
} from 'lucide-react';
import { getPaymentsFn } from '../server/workspace-functions.ts';
import type { PaymentRow } from '../server/workspace.ts';
import { formatPaise } from '../domain/money.ts';
import { formatDateTime, humanize } from '../lib/format.ts';
import { EmptyState, ErrorNotice, PageHeader, Pill, SectionCard, StatusPill } from '../components/ui.tsx';

export const Route = createFileRoute('/payments')({
  validateSearch: (search: Record<string, unknown>): { q?: string } => ({
    q: typeof search.q === 'string' && search.q.trim() ? search.q.trim() : undefined,
  }),
  loader: async () => getPaymentsFn(),
  pendingComponent: PaymentsPending,
  errorComponent: PaymentsError,
  component: PaymentsPage,
});

function sourceLabel(source: string): string {
  switch (source) {
    case 'initial_attempt':
      return 'Initial attempt';
    case 'retry':
      return 'Recovery retry';
    case 'external':
      return 'External payment';
    default:
      return humanize(source);
  }
}

function statusLabelForPayment(status: string): string {
  return status === 'succeeded' ? 'Succeeded' : status === 'failed' ? 'Failed' : status === 'pending' ? 'Pending' : humanize(status);
}

function statusToneForPayment(status: string): 'success' | 'danger' | 'warning' {
  return status === 'succeeded' ? 'success' : status === 'failed' ? 'danger' : 'warning';
}

function PaymentsPage() {
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const [query, setQuery] = useState(search.q ?? '');
  const [status, setStatus] = useState('all');
  const [source, setSource] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(search.q ? null : (data.payments[0]?.id ?? null));

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return data.payments.filter((payment) => {
      if (needle) {
        const haystack = `${payment.id} ${payment.customerName} ${payment.invoiceId} ${payment.invoiceDescription} ${payment.failureCode ?? ''} ${payment.actionId ?? ''}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      if (status !== 'all' && payment.status !== status) return false;
      if (source !== 'all' && payment.source !== source) return false;
      return true;
    });
  }, [data.payments, query, status, source]);

  const selected: PaymentRow | undefined = filtered.find((payment) => payment.id === selectedId) ?? filtered[0] ?? data.payments[0];

  const timeline = useMemo(() => {
    if (!selected) return [];
    const invoicePayments = data.payments
      .filter((payment) => payment.invoiceId === selected.invoiceId)
      .map((payment) => ({
        id: `payment:${payment.id}`,
        at: payment.attemptedAt,
        title: payment.status === 'succeeded' ? 'Payment succeeded' : payment.status === 'failed' ? 'Payment failed' : `Payment ${humanize(payment.status)}`,
        detail: `${payment.id} · ${formatPaise(payment.amountPaise)} · ${sourceLabel(payment.source)}${payment.failureCode ? ` · ${payment.failureCode}` : ''}${payment.failureMessage ? ` — ${payment.failureMessage}` : ''}`,
        tone: payment.status === 'succeeded' ? 'good' : payment.status === 'failed' ? 'bad' : 'warn',
      }));
    const invoiceRetries = data.retries
      .filter((retry) => retry.invoiceId === selected.invoiceId)
      .map((retry) => ({
        id: `retry:${retry.actionId}`,
        at: retry.retryAt,
        title: `Retry scheduled · ${humanize(retry.status)}`,
        detail: `${retry.actionId} · scheduled for ${formatDateTime(retry.retryAt)}${retry.outboxStatus ? ` · outbox ${humanize(retry.outboxStatus)}` : ' · not committed to outbox'}${retry.attempts ? ` · attempts ${retry.attempts}` : ''}`,
        tone: retry.status === 'rejected' ? 'bad' : retry.outboxStatus === 'dispatched' ? 'good' : 'warn',
      }));
    return [...invoicePayments, ...invoiceRetries].sort((a, b) => b.at.localeCompare(a.at));
  }, [data.payments, data.retries, selected]);

  const succeeded = data.payments.filter((payment) => payment.status === 'succeeded').length;
  const failed = data.payments.filter((payment) => payment.status === 'failed').length;
  const pendingRetries = data.retries.filter((retry) => retry.status === 'pending' || retry.status === 'approved').length;
  const hasFilters = query.trim() !== '' || status !== 'all' || source !== 'all';

  function clearFilters() {
    setQuery('');
    setStatus('all');
    setSource('all');
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Payments"
        title="Payment Attempts"
        description="Track payment attempts, failure codes, retry schedules and the stored payment timeline. Every row is an actual payment or retry record."
        actions={
          <>
            <Pill tone="neutral">{data.payments.length} attempt(s)</Pill>
            <Pill tone="primary">Simulated billing adapter</Pill>
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'All payment attempts', value: data.payments.length, hint: 'Stored initial, retry and external payments', icon: CreditCard, tone: 'primary' },
          { label: 'Successful payments', value: succeeded, hint: 'Payments with stored status succeeded', icon: CheckCircle2, tone: 'success' },
          { label: 'Failed payments', value: failed, hint: 'Payments with stored status failed', icon: XCircle, tone: 'danger' },
          { label: 'Scheduled retries', value: data.retries.length, hint: `${pendingRetries} pending or approved retry action(s)`, icon: RotateCcw, tone: 'warning' },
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
                  item.tone === 'success'
                    ? 'bg-[var(--success-soft)] text-[var(--success)]'
                    : item.tone === 'danger'
                      ? 'bg-[var(--critical-soft)] text-[var(--critical)]'
                      : item.tone === 'warning'
                        ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                        : 'bg-[var(--primary-soft)] text-[var(--primary)]'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
          );
        })}
      </div>

      <div className="grid gap-4 xl:grid-cols-12">
        <SectionCard
          className="xl:col-span-8"
          title="Payment attempt history"
          subtitle="Select a row to show its invoice timeline on the right."
          action={<Pill tone="neutral">{filtered.length} shown</Pill>}
          bodyClassName="!px-0 !py-0"
        >
          <div className="flex flex-col gap-2 border-b border-[var(--border)] px-4 py-3.5 sm:flex-row sm:items-center sm:px-5">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle)]" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search invoice, customer, failure code…"
                aria-label="Search payment attempts"
                className="input !pl-8"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select aria-label="Filter payment status" className="select" value={status} onChange={(event) => setStatus(event.target.value)}>
                <option value="all">All statuses</option>
                <option value="succeeded">Succeeded</option>
                <option value="failed">Failed</option>
                <option value="pending">Pending</option>
              </select>
              <select aria-label="Filter payment source" className="select" value={source} onChange={(event) => setSource(event.target.value)}>
                <option value="all">All sources</option>
                <option value="initial_attempt">Initial attempt</option>
                <option value="retry">Recovery retry</option>
                <option value="external">External payment</option>
              </select>
            </div>
          </div>
          {hasFilters && (
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface-3)] px-4 py-2 sm:px-5">
              <p className="text-[10.5px] text-[var(--muted)]">
                Showing {filtered.length} of {data.payments.length} payment attempts after filters.
              </p>
              <button type="button" onClick={clearFilters} className="btn btn-ghost btn-sm">Clear filters</button>
            </div>
          )}

          {filtered.length === 0 ? (
            <div className="p-4 sm:p-5">
              <EmptyState
                icon={CreditCard}
                title={data.payments.length === 0 ? 'No payment attempts yet' : 'No attempts match these filters'}
                description={data.payments.length === 0 ? 'Seed the database or run a scenario to store payment attempts.' : 'Change the search or filters to see stored payment attempts.'}
                action={hasFilters ? <button type="button" onClick={clearFilters} className="btn btn-secondary btn-sm">Clear filters</button> : undefined}
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[880px] text-left">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--surface-3)] text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">
                    <th className="px-4 py-2.5 sm:px-5">Date &amp; time</th>
                    <th className="px-3 py-2.5">Customer / invoice</th>
                    <th className="px-3 py-2.5 text-right">Amount</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5">Failure code</th>
                    <th className="px-3 py-2.5">Source</th>
                    <th className="px-4 py-2.5 text-right sm:px-5">Timeline</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filtered.map((payment) => {
                    const active = selected?.id === payment.id;
                    return (
                      <tr key={payment.id} className={`hover-row ${active ? 'bg-[var(--primary-soft)]/60' : ''}`}>
                        <td className="whitespace-nowrap px-4 py-3 align-top sm:px-5">
                          <p className="font-mono text-[10.5px] text-[var(--text)]">{formatDateTime(payment.attemptedAt)}</p>
                          <p className="mt-0.5 font-mono text-[9.5px] text-[var(--muted)]">{payment.id}</p>
                        </td>
                        <td className="px-3 py-3 align-top">
                          <p className="text-xs font-semibold text-[var(--text)]">{payment.customerName}</p>
                          <p className="mt-0.5 font-mono text-[10px] text-[var(--muted)]">{payment.invoiceId}</p>
                          <p className="mt-0.5 max-w-[180px] truncate text-[10px] text-[var(--muted)]">{payment.invoiceDescription}</p>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right align-top text-xs font-semibold text-[var(--text)]">{formatPaise(payment.amountPaise)}</td>
                        <td className="whitespace-nowrap px-3 py-3 align-top">
                          <Pill tone={statusToneForPayment(payment.status)}>{statusLabelForPayment(payment.status)}</Pill>
                        </td>
                        <td className="px-3 py-3 align-top">
                          {payment.failureCode ? (
                            <>
                              <Pill tone="danger">{humanize(payment.failureCode)}</Pill>
                              {payment.failureMessage && <p className="mt-1 max-w-[170px] text-[10px] leading-snug text-[var(--muted)]">{payment.failureMessage}</p>}
                            </>
                          ) : (
                            <span className="text-[11px] text-[var(--subtle)]">—</span>
                          )}
                        </td>
                        <td className="px-3 py-3 align-top">
                          <Pill tone={payment.source === 'retry' ? 'success' : payment.source === 'external' ? 'cyan' : 'neutral'}>{sourceLabel(payment.source)}</Pill>
                          {payment.actionId && <p className="mt-1 font-mono text-[9.5px] text-[var(--muted)]">{payment.actionId}</p>}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right align-top sm:px-5">
                          <button
                            type="button"
                            onClick={() => setSelectedId(payment.id)}
                            className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
                            aria-label={`Show timeline for payment ${payment.id}`}
                          >
                            {active ? 'Selected' : 'View timeline'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>

        <div className="xl:col-span-4">
          <SectionCard
            title="Payment timeline"
            subtitle={selected ? `${selected.customerName} · ${selected.invoiceId} · ${selected.invoiceDescription}` : 'Select a payment attempt to view its timeline.'}
            className="xl:sticky xl:top-24"
            action={selected ? <StatusPill status={selected.status} label={statusLabelForPayment(selected.status)} /> : undefined}
          >
            {!selected ? (
              <EmptyState icon={Clock3} title="No payment selected" description="Store or seed a payment attempt to inspect its timeline." compact />
            ) : (
              <>
                <div className="mb-3 grid grid-cols-2 gap-2">
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-2.5">
                    <p className="text-[10px] uppercase tracking-[0.07em] text-[var(--muted)]">Selected attempt</p>
                    <p className="mt-1 text-sm font-semibold text-[var(--text)]">{formatPaise(selected.amountPaise)}</p>
                    <p className="mt-0.5 font-mono text-[9.5px] text-[var(--muted)]">{selected.id}</p>
                  </div>
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-2.5">
                    <p className="text-[10px] uppercase tracking-[0.07em] text-[var(--muted)]">Invoice</p>
                    <p className="mt-1 truncate font-mono text-[11px] font-semibold text-[var(--text)]">{selected.invoiceId}</p>
                    <p className="mt-0.5 text-[10px] text-[var(--muted)]">{sourceLabel(selected.source)}</p>
                  </div>
                </div>
                {selected.caseId && (
                  <Link to="/cases/$caseId" params={{ caseId: selected.caseId }} className="btn btn-secondary btn-sm mb-3 w-full justify-between">
                    Open related case {selected.caseId} <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                )}
                {timeline.length === 0 ? (
                  <EmptyState icon={Clock3} title="No timeline events" description="No payments or retry schedules are stored for this invoice." compact />
                ) : (
                  <ol className="relative space-y-3">
                    {timeline.map((event) => (
                      <li key={event.id} className="flex gap-2.5">
                        <span
                          className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                            event.tone === 'good' ? 'bg-[var(--success)]' : event.tone === 'bad' ? 'bg-[var(--critical)]' : 'bg-[var(--warning)]'
                          }`}
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface-3)] px-3 py-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <p className="text-[11.5px] font-semibold text-[var(--text)]">{event.title}</p>
                            <span className="font-mono text-[9.5px] text-[var(--muted)]">{formatDateTime(event.at)}</span>
                          </div>
                          <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--muted)]">{event.detail}</p>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </>
            )}
          </SectionCard>
        </div>
      </div>

      <SectionCard
        title="Retry schedules"
        subtitle="Actual retry_payment actions stored for the simulated billing adapter. A retry waits for its scheduled time."
        action={<Pill tone="neutral">{data.retries.length} schedule(s)</Pill>}
        bodyClassName="!px-0 !py-0"
      >
        {data.retries.length === 0 ? (
          <div className="p-4 sm:p-5">
            <EmptyState
              icon={RotateCcw}
              title="No retry schedules stored"
              description="Run a retry scenario (for example Scenario 1 — Insufficient funds) to create a retry_payment action."
              compact
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[800px] text-left">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--surface-3)] text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">
                  <th className="px-4 py-2.5 sm:px-5">Retry at</th>
                  <th className="px-3 py-2.5">Customer</th>
                  <th className="px-3 py-2.5">Invoice</th>
                  <th className="px-3 py-2.5">Action</th>
                  <th className="px-3 py-2.5">Action status</th>
                  <th className="px-3 py-2.5">Outbox</th>
                  <th className="px-3 py-2.5">Attempts</th>
                  <th className="px-4 py-2.5 sm:px-5">Case</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {data.retries.map((retry) => (
                  <tr key={retry.actionId} className="hover-row">
                    <td className="whitespace-nowrap px-4 py-3 align-top font-mono text-[10.5px] text-[var(--text)] sm:px-5">{formatDateTime(retry.retryAt)}</td>
                    <td className="px-3 py-3 align-top text-xs font-medium text-[var(--text)]">{retry.customerName}</td>
                    <td className="whitespace-nowrap px-3 py-3 align-top font-mono text-[10.5px] text-[var(--muted)]">{retry.invoiceId}</td>
                    <td className="whitespace-nowrap px-3 py-3 align-top font-mono text-[10px] text-[var(--muted)]">{retry.actionId}</td>
                    <td className="whitespace-nowrap px-3 py-3 align-top"><StatusPill status={retry.status} /></td>
                    <td className="px-3 py-3 align-top">
                      {retry.outboxStatus ? (
                        <>
                          <StatusPill status={retry.outboxStatus} />
                          {retry.lastError && <p className="mt-1 max-w-[180px] text-[10px] text-[var(--critical)]">{retry.lastError}</p>}
                        </>
                      ) : (
                        <span className="text-[11px] text-[var(--subtle)]">Not committed</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 align-top text-[11px] text-[var(--muted)]">{retry.attempts ?? '—'}</td>
                    <td className="whitespace-nowrap px-4 py-3 align-top sm:px-5">
                      <Link to="/cases/$caseId" params={{ caseId: retry.caseId }} className="inline-flex items-center gap-1 font-mono text-[10.5px] font-semibold text-[var(--primary)] hover:underline">
                        {retry.caseId} <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="border-t border-[var(--border)] px-4 py-3 text-[10.5px] leading-relaxed text-[var(--muted)] sm:px-5">
          Retry due dates use the simulated clock. A retry marked pending is not a successful payment. It is verified only
          after dispatch, billing-adapter execution and reconciliation produce a stored payment record.
        </p>
      </SectionCard>
    </div>
  );
}

function PaymentsPending() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading payment attempts">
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

function PaymentsError({ error }: { error: unknown }) {
  return (
    <div className="panel mx-auto max-w-xl p-6">
      <p className="label-caps text-[var(--critical)]">Failed to load payments</p>
      <h1 className="mt-2 text-lg font-semibold text-[var(--text)]">Payment attempts could not be loaded</h1>
      <div className="mt-3">
        <ErrorNotice>{error instanceof Error ? error.message : String(error)}</ErrorNotice>
      </div>
    </div>
  );
}
