import { useEffect, useMemo, useState } from 'react';
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import {
  ArrowUpRight,
  Building2,
  CalendarDays,
  CircleDollarSign,
  CreditCard,
  FileText,
  History,
  Search,
  ShieldAlert,
  UserRound,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { getCustomersFn } from '../server/workspace-functions.ts';
import type { CustomerProfile } from '../server/workspace.ts';
import { formatPaise } from '../domain/money.ts';
import { formatDate, formatDateTime, humanize } from '../lib/format.ts';
import {
  EmptyState,
  ErrorNotice,
  PageHeader,
  Pill,
  StatusPill,
  Tabs,
  type Tone,
} from '../components/ui.tsx';

export const Route = createFileRoute('/customers')({
  validateSearch: (search: Record<string, unknown>): { customer?: string } => ({
    customer: typeof search.customer === 'string' && search.customer.trim() ? search.customer.trim() : undefined,
  }),
  loader: async () => getCustomersFn(),
  pendingComponent: CustomersPending,
  errorComponent: CustomersError,
  component: CustomersPage,
});

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

function riskTone(risk: string): Tone {
  return risk === 'high' ? 'danger' : risk === 'medium' ? 'warning' : 'success';
}

function paymentSource(source: string): string {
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

function paymentStatusLabel(status: string): string {
  return status === 'succeeded' ? 'Succeeded' : status === 'failed' ? 'Failed' : status === 'pending' ? 'Pending' : humanize(status);
}

function CustomersPage() {
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const [listQuery, setListQuery] = useState('');
  const [tab, setTab] = useState('overview');

  const selected: CustomerProfile | undefined =
    data.customers.find((customer) => customer.id === search.customer) ?? data.customers[0];

  useEffect(() => {
    setTab('overview');
  }, [selected?.id]);

  const filteredCustomers = useMemo(() => {
    const needle = listQuery.trim().toLowerCase();
    if (!needle) return data.customers;
    return data.customers.filter((customer) =>
      `${customer.name} ${customer.email} ${customer.id} ${customer.planName}`.toLowerCase().includes(needle),
    );
  }, [data.customers, listQuery]);

  if (!selected) {
    return (
      <div className="space-y-5">
        <PageHeader eyebrow="Customers" title="Customer Details" description="Customer profiles, subscription context, invoices, payments and recovery history." />
        <div className="panel p-5">
          <EmptyState icon={Users} title="No customers stored" description="Seed the database or run a demo scenario to create customer records." />
        </div>
      </div>
    );
  }

  function selectCustomer(id: string) {
    void navigate({ to: '/customers', search: { customer: id } });
  }

  const hasOpenInvoice = selected.openInvoiceValuePaise > 0;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Customers"
        title="Customer Details"
        description="A customer profile built only from stored invoices, payments, cases and actions. Risk and subscription status are derived signals, clearly labelled."
        actions={
          <>
            <Pill tone="neutral">{data.customers.length} customer(s)</Pill>
            <Pill tone="primary">Data from current database</Pill>
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        <aside className="panel flex flex-col overflow-hidden lg:sticky lg:top-24 lg:max-h-[calc(100vh-7rem)]">
          <div className="border-b border-[var(--border)] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text)]">Customers</h2>
              <Pill tone="neutral">{filteredCustomers.length}</Pill>
            </div>
            <div className="relative mt-2.5">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle)]" aria-hidden="true" />
              <input
                type="search"
                value={listQuery}
                onChange={(event) => setListQuery(event.target.value)}
                placeholder="Search customer…"
                aria-label="Search customers"
                className="input !pl-8 !text-xs"
              />
            </div>
          </div>
          <div className="scroll-thin flex-1 overflow-y-auto p-2">
            {filteredCustomers.length === 0 ? (
              <p className="px-2 py-5 text-center text-xs text-[var(--muted)]">No customer matches “{listQuery.trim()}”.</p>
            ) : (
              <ul className="space-y-1">
                {filteredCustomers.map((customer) => {
                  const active = customer.id === selected.id;
                  return (
                    <li key={customer.id}>
                      <button
                        type="button"
                        onClick={() => selectCustomer(customer.id)}
                        className={`flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2.5 text-left transition-colors ${
                          active
                            ? 'border-[color-mix(in_srgb,var(--primary)_28%,transparent)] bg-[var(--primary-soft)]'
                            : 'border-transparent hover:bg-[var(--surface-2)]'
                        }`}
                        aria-current={active ? 'true' : undefined}
                      >
                        <span
                          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                            active ? 'bg-[var(--primary)] text-[var(--primary-contrast)]' : 'bg-[var(--surface-2)] text-[var(--muted)]'
                          }`}
                        >
                          {initials(customer.name)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-semibold text-[var(--text)]">{customer.name}</span>
                          <span className="mt-0.5 block truncate text-[10px] text-[var(--muted)]">
                            {customer.planName} · {customer.openInvoiceValuePaise > 0 ? `${formatPaise(customer.openInvoiceValuePaise)} open` : 'No open invoice'}
                          </span>
                        </span>
                        <span className={`h-2 w-2 shrink-0 rounded-full ${customer.risk === 'high' ? 'bg-[var(--critical)]' : customer.risk === 'medium' ? 'bg-[var(--warning)]' : 'bg-[var(--success)]'}`} title={`Derived risk: ${customer.risk}`} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>

        <div className="min-w-0 space-y-4">
          {/* Profile header */}
          <section className="panel overflow-hidden">
            <div className="bg-gradient-to-r from-[var(--primary-soft)] via-transparent to-[var(--surface)] p-4 sm:p-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#3157D5] to-[#60A5FA] text-base font-bold text-white shadow-[0_10px_25px_-12px_rgba(49,87,213,0.8)]">
                    {initials(selected.name)}
                  </span>
                  <div className="min-w-0">
                    <h2 className="truncate text-xl font-semibold tracking-tight text-[var(--text)]">{selected.name}</h2>
                    <p className="mt-0.5 truncate text-xs text-[var(--muted)]">{selected.email}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <Pill tone="neutral">
                        <UserRound className="h-3 w-3" aria-hidden="true" /> {selected.id}
                      </Pill>
                      <Pill tone="neutral">
                        <CalendarDays className="h-3 w-3" aria-hidden="true" /> Since {formatDate(selected.createdAt)}
                      </Pill>
                      <Pill tone={hasOpenInvoice ? 'warning' : 'success'}>{selected.subscriptionStatus}</Pill>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 sm:min-w-[220px]">
                  <span
                    className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                      selected.risk === 'high'
                        ? 'bg-[var(--critical-soft)] text-[var(--critical)]'
                        : selected.risk === 'medium'
                          ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                          : 'bg-[var(--success-soft)] text-[var(--success)]'
                    }`}
                  >
                    <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">Customer risk</p>
                      <Pill tone={riskTone(selected.risk)}>{selected.risk === 'high' ? 'High risk' : selected.risk === 'medium' ? 'Medium risk' : 'Low risk'}</Pill>
                    </div>
                    <p className="mt-1 text-[10px] leading-relaxed text-[var(--muted)]">{selected.riskBasis}</p>
                  </div>
                </div>
              </div>
            </div>

            <div className="grid gap-px border-t border-[var(--border)] bg-[var(--border)] sm:grid-cols-2 xl:grid-cols-4">
              {[
                {
                  label: 'Current plan',
                  value: selected.planName,
                  hint: selected.planPricePaise > 0 ? `${formatPaise(selected.planPricePaise)} per month` : 'No priced invoice',
                  icon: Building2,
                },
                {
                  label: 'Subscription status',
                  value: selected.subscriptionStatus,
                  hint: selected.subscriptionNote,
                  icon: CalendarDays,
                },
                {
                  label: 'Paid invoice value to date',
                  value: formatPaise(selected.paidInvoiceValuePaise),
                  hint: 'Sum of paid invoices. This is not a forecast or estimated lifetime value.',
                  icon: CircleDollarSign,
                },
                {
                  label: 'Open invoice value',
                  value: formatPaise(selected.openInvoiceValuePaise),
                  hint: `${selected.invoices.filter((invoice) => invoice.status === 'open').length} open invoice(s) stored`,
                  icon: Wallet,
                },
              ].map((stat) => {
                const Icon = stat.icon;
                return (
                  <div key={stat.label} className="bg-[var(--surface)] px-4 py-3.5">
                    <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">
                      <Icon className="h-3 w-3" aria-hidden="true" /> {stat.label}
                    </div>
                    <p className="mt-1.5 truncate text-lg font-semibold tracking-tight text-[var(--text)]">{stat.value}</p>
                    <p className="mt-1 text-[10px] leading-relaxed text-[var(--muted)]">{stat.hint}</p>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Tabs */}
          <section className="panel overflow-hidden">
            <Tabs
              className="px-3 pt-2 sm:px-4"
              value={tab}
              onChange={setTab}
              tabs={[
                { id: 'overview', label: 'Overview' },
                { id: 'invoices', label: 'Invoices', count: selected.invoices.length },
                { id: 'payments', label: 'Payments', count: selected.payments.length },
                { id: 'recovery', label: 'Recovery attempts', count: selected.recoveryAttempts.length },
                { id: 'activity', label: 'Activity timeline', count: selected.timeline.length },
              ]}
            />

            <div className="p-4 sm:p-5">
              {tab === 'overview' && (
                <div className="grid gap-4 lg:grid-cols-2">
                  <div className="space-y-4">
                    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-4">
                      <div className="flex items-center gap-2">
                        <FileText className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
                        <h3 className="text-xs font-semibold text-[var(--text)]">Subscription information</h3>
                      </div>
                      <dl className="mt-3 grid grid-cols-2 gap-3 text-[11px]">
                        <div>
                          <dt className="text-[var(--muted)]">Plan</dt>
                          <dd className="mt-0.5 font-semibold text-[var(--text)]">{selected.planName}</dd>
                        </div>
                        <div>
                          <dt className="text-[var(--muted)]">Monthly price</dt>
                          <dd className="mt-0.5 font-semibold text-[var(--text)]">{formatPaise(selected.planPricePaise)}</dd>
                        </div>
                        <div>
                          <dt className="text-[var(--muted)]">Derived status</dt>
                          <dd className="mt-0.5 font-semibold text-[var(--text)]">{selected.subscriptionStatus}</dd>
                        </div>
                        <div>
                          <dt className="text-[var(--muted)]">Customer since</dt>
                          <dd className="mt-0.5 font-semibold text-[var(--text)]">{formatDate(selected.createdAt)}</dd>
                        </div>
                      </dl>
                      <p className="mt-2.5 text-[10px] leading-relaxed text-[var(--muted)]">
                        The database has no separate subscription table. Plan and status are derived from the latest and
                        open invoices; this is stated so the screen does not present inferred data as stored fact.
                      </p>
                    </div>

                    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-4">
                      <div className="flex items-center gap-2">
                        <ShieldAlert className="h-4 w-4 text-[var(--warning)]" aria-hidden="true" />
                        <h3 className="text-xs font-semibold text-[var(--text)]">Customer risk indicator</h3>
                      </div>
                      <div className="mt-3 flex items-center gap-2">
                        <Pill tone={riskTone(selected.risk)}>{selected.risk === 'high' ? 'High risk' : selected.risk === 'medium' ? 'Medium risk' : 'Low risk'}</Pill>
                        <span className="text-[10.5px] text-[var(--muted)]">Derived from stored payment and case records</span>
                      </div>
                      <p className="mt-2 text-[11px] leading-relaxed text-[var(--text)]">{selected.riskBasis}</p>
                      <p className="mt-1.5 text-[10px] leading-relaxed text-[var(--muted)]">
                        This is a rule-based display signal, not a model score. The policy kernel always makes the real
                        eligibility decision for each action.
                      </p>
                    </div>
                  </div>

                  <div className="space-y-4">
                    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-4">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <CreditCard className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
                          <h3 className="text-xs font-semibold text-[var(--text)]">Recent invoices</h3>
                        </div>
                        <Pill tone="neutral">{selected.invoices.length}</Pill>
                      </div>
                      {selected.invoices.length === 0 ? (
                        <p className="mt-3 text-[11px] text-[var(--muted)]">No invoices stored.</p>
                      ) : (
                        <ul className="mt-3 space-y-2">
                          {selected.invoices.slice(0, 3).map((invoice) => (
                            <li key={invoice.id} className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="truncate text-[11px] font-medium text-[var(--text)]">{invoice.description}</p>
                                <p className="mt-0.5 font-mono text-[9.5px] text-[var(--muted)]">{invoice.id} · due {formatDate(invoice.dueAt)}</p>
                              </div>
                              <div className="shrink-0 text-right">
                                <p className="text-[11px] font-semibold text-[var(--text)]">{formatPaise(invoice.amountPaise)}</p>
                                <StatusPill status={invoice.status} />
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-4">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <History className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
                          <h3 className="text-xs font-semibold text-[var(--text)]">Recent recovery attempts</h3>
                        </div>
                        <Pill tone="neutral">{selected.recoveryAttempts.length}</Pill>
                      </div>
                      {selected.recoveryAttempts.length === 0 ? (
                        <p className="mt-3 text-[11px] text-[var(--muted)]">No proposed recovery actions stored for this customer.</p>
                      ) : (
                        <ul className="mt-3 space-y-2">
                          {selected.recoveryAttempts.slice(0, 3).map((action) => (
                            <li key={action.actionId} className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <Link to="/cases/$caseId" params={{ caseId: action.caseId }} className="truncate text-[11px] font-medium text-[var(--text)] hover:text-[var(--primary)]">
                                  {action.typeLabel} <span className="font-normal text-[var(--muted)]">· {action.termsSummary}</span>
                                </Link>
                                <p className="mt-0.5 font-mono text-[9.5px] text-[var(--muted)]">{action.actionId}</p>
                              </div>
                              <StatusPill status={action.status} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-4">
                      <div className="flex items-center gap-2">
                        <History className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
                        <h3 className="text-xs font-semibold text-[var(--text)]">Latest activity</h3>
                      </div>
                      {selected.timeline.length === 0 ? (
                        <p className="mt-3 text-[11px] text-[var(--muted)]">No activity records stored.</p>
                      ) : (
                        <ul className="mt-3 space-y-2">
                          {selected.timeline.slice(0, 4).map((event) => (
                            <li key={event.id} className="flex gap-2">
                              <span
                                className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                                  event.tone === 'good'
                                    ? 'bg-[var(--success)]'
                                    : event.tone === 'bad'
                                      ? 'bg-[var(--critical)]'
                                      : event.tone === 'warn'
                                        ? 'bg-[var(--warning)]'
                                        : 'bg-[var(--subtle)]'
                                }`}
                                aria-hidden="true"
                              />
                              <div className="min-w-0">
                                <p className="text-[11px] font-medium text-[var(--text)]">{event.title}</p>
                                <p className="mt-0.5 truncate text-[10px] text-[var(--muted)]">{event.detail}</p>
                                <p className="font-mono text-[9.5px] text-[var(--subtle)]">{formatDateTime(event.at)}</p>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {tab === 'invoices' && (
                <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
                  <table className="w-full min-w-[760px] text-left">
                    <thead>
                      <tr className="border-b border-[var(--border)] bg-[var(--surface-3)] text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">
                        <th className="px-3 py-2.5">Invoice ID</th>
                        <th className="px-3 py-2.5">Description</th>
                        <th className="px-3 py-2.5">Plan</th>
                        <th className="px-3 py-2.5 text-right">Amount</th>
                        <th className="px-3 py-2.5">Status</th>
                        <th className="px-3 py-2.5">Due</th>
                        <th className="px-3 py-2.5">Paid</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {selected.invoices.map((invoice) => (
                        <tr key={invoice.id} className="hover-row">
                          <td className="whitespace-nowrap px-3 py-3 font-mono text-[10.5px] text-[var(--muted)]">{invoice.id}</td>
                          <td className="px-3 py-3 text-xs text-[var(--text)]">{invoice.description}</td>
                          <td className="whitespace-nowrap px-3 py-3 text-[11px] text-[var(--muted)]">{invoice.planName}</td>
                          <td className="whitespace-nowrap px-3 py-3 text-right text-xs font-semibold text-[var(--text)]">{formatPaise(invoice.amountPaise)}</td>
                          <td className="whitespace-nowrap px-3 py-3"><StatusPill status={invoice.status} /></td>
                          <td className="whitespace-nowrap px-3 py-3 text-[11px] text-[var(--muted)]">{formatDate(invoice.dueAt)}</td>
                          <td className="whitespace-nowrap px-3 py-3 text-[11px] text-[var(--muted)]">{invoice.paidAt ? formatDate(invoice.paidAt) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {tab === 'payments' && (
                <>
                  {selected.payments.length === 0 ? (
                    <EmptyState icon={CreditCard} title="No payment attempts" description="No payment record is stored for this customer." compact />
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
                      <table className="w-full min-w-[780px] text-left">
                        <thead>
                          <tr className="border-b border-[var(--border)] bg-[var(--surface-3)] text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">
                            <th className="px-3 py-2.5">Payment ID</th>
                            <th className="px-3 py-2.5">Attempted</th>
                            <th className="px-3 py-2.5">Invoice</th>
                            <th className="px-3 py-2.5 text-right">Amount</th>
                            <th className="px-3 py-2.5">Status</th>
                            <th className="px-3 py-2.5">Source</th>
                            <th className="px-3 py-2.5">Failure</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]">
                          {selected.payments.map((payment) => (
                            <tr key={payment.id} className="hover-row">
                              <td className="whitespace-nowrap px-3 py-3 font-mono text-[10.5px] text-[var(--muted)]">{payment.id}</td>
                              <td className="whitespace-nowrap px-3 py-3 text-[10.5px] text-[var(--muted)]">{formatDateTime(payment.attemptedAt)}</td>
                              <td className="whitespace-nowrap px-3 py-3 font-mono text-[10.5px] text-[var(--muted)]">{payment.invoiceId}</td>
                              <td className="whitespace-nowrap px-3 py-3 text-right text-xs font-semibold text-[var(--text)]">{formatPaise(payment.amountPaise)}</td>
                              <td className="whitespace-nowrap px-3 py-3">
                                <Pill tone={payment.status === 'succeeded' ? 'success' : payment.status === 'failed' ? 'danger' : 'warning'}>{paymentStatusLabel(payment.status)}</Pill>
                              </td>
                              <td className="whitespace-nowrap px-3 py-3 text-[11px] text-[var(--muted)]">{paymentSource(payment.source)}</td>
                              <td className="px-3 py-3 text-[10.5px] text-[var(--muted)]">
                                {payment.failureCode ? (
                                  <>
                                    <span className="font-mono text-[var(--critical)]">{payment.failureCode}</span>
                                    {payment.failureMessage ? ` — ${payment.failureMessage}` : ''}
                                  </>
                                ) : (
                                  '—'
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}

              {tab === 'recovery' && (
                <>
                  {selected.recoveryAttempts.length === 0 ? (
                    <EmptyState icon={Wallet} title="No recovery attempts" description="No proposed action is stored for this customer." compact />
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
                      <table className="w-full min-w-[820px] text-left">
                        <thead>
                          <tr className="border-b border-[var(--border)] bg-[var(--surface-3)] text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--muted)]">
                            <th className="px-3 py-2.5">Case</th>
                            <th className="px-3 py-2.5">Action</th>
                            <th className="px-3 py-2.5">Terms</th>
                            <th className="px-3 py-2.5">Status</th>
                            <th className="px-3 py-2.5">Source</th>
                            <th className="px-3 py-2.5">Invoice</th>
                            <th className="px-3 py-2.5">Created</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]">
                          {selected.recoveryAttempts.map((action) => (
                            <tr key={action.actionId} className="hover-row">
                              <td className="px-3 py-3 align-top">
                                <Link to="/cases/$caseId" params={{ caseId: action.caseId }} className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--primary)] hover:underline">
                                  {action.caseId} <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                                </Link>
                              </td>
                              <td className="px-3 py-3 align-top">
                                <p className="text-xs font-medium text-[var(--text)]">{action.typeLabel}</p>
                                <p className="mt-0.5 font-mono text-[9.5px] text-[var(--muted)]">{action.actionId}</p>
                              </td>
                              <td className="px-3 py-3 align-top text-[11px] text-[var(--muted)]">{action.termsSummary}</td>
                              <td className="whitespace-nowrap px-3 py-3 align-top"><StatusPill status={action.status} /></td>
                              <td className="whitespace-nowrap px-3 py-3 align-top text-[11px] text-[var(--muted)]">{humanize(action.source)}</td>
                              <td className="whitespace-nowrap px-3 py-3 align-top font-mono text-[10.5px] text-[var(--muted)]">{action.invoiceId}</td>
                              <td className="whitespace-nowrap px-3 py-3 align-top text-[10.5px] text-[var(--muted)]">{formatDateTime(action.createdAt)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}

              {tab === 'activity' && (
                <>
                  {selected.timeline.length === 0 ? (
                    <EmptyState icon={History} title="No activity" description="No invoices, payments or recovery actions are stored for this customer." compact />
                  ) : (
                    <ol className="relative space-y-3">
                      {selected.timeline.map((event) => (
                        <li key={event.id} className="flex gap-3">
                          <span
                            className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                              event.tone === 'good'
                                ? 'bg-[var(--success)]'
                                : event.tone === 'bad'
                                  ? 'bg-[var(--critical)]'
                                  : event.tone === 'warn'
                                    ? 'bg-[var(--warning)]'
                                    : 'bg-[var(--subtle)]'
                            }`}
                            aria-hidden="true"
                          />
                          <div className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface-3)] px-3 py-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-xs font-semibold text-[var(--text)]">{event.title}</p>
                              <span className="font-mono text-[9.5px] text-[var(--muted)]">{formatDateTime(event.at)}</span>
                            </div>
                            <p className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">{event.detail}</p>
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                </>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function CustomersPending() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading customers">
      <div className="shimmer h-10 w-64 rounded-xl" />
      <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        <div className="shimmer h-96 rounded-2xl" />
        <div className="shimmer h-[420px] rounded-2xl" />
      </div>
    </div>
  );
}

function CustomersError({ error }: { error: unknown }) {
  return (
    <div className="panel mx-auto max-w-xl p-6">
      <p className="label-caps text-[var(--critical)]">Failed to load customers</p>
      <h1 className="mt-2 text-lg font-semibold text-[var(--text)]">Customer data could not be loaded</h1>
      <div className="mt-3">
        <ErrorNotice>{error instanceof Error ? error.message : String(error)}</ErrorNotice>
      </div>
    </div>
  );
}
