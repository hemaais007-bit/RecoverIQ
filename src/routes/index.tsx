import { Link, createFileRoute } from '@tanstack/react-router';
import { listCasesFn } from '../server/functions.ts';
import { formatPaise } from '../domain/money.ts';
import { closeReasonLabel, scenarioLabel } from '../domain/labels.ts';
import { ScenarioLauncher } from '../components/ScenarioLauncher.tsx';
import { Badge, CloseReasonBadge, StatusBadge } from '../components/Badges.tsx';

export const Route = createFileRoute('/')({
  loader: async () => {
    return listCasesFn();
  },
  pendingComponent: HomePending,
  errorComponent: HomeError,
  component: HomePage,
});

function HomePage() {
  const data = Route.useLoaderData();
  const { cases, summary, modelMode, usingDevPglite } = data;
  const recoveryRate = `${Math.round(summary.recoveryRate * 100)}%`;
  const excluded = summary.byClassification.already_paid;
  const externallyRecovered = summary.byClassification.externally_recovered;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="label-caps">Recovery cases</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-50">Cases</h1>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-zinc-400">
            Open a case to see the customer, invoice, payment history, agent timeline with trace,
            policy checks and the before/after action ledger. Financial actions run only from the
            explicit <span className="font-medium text-zinc-200">Commit approved actions</span> step.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={modelMode === 'mock' ? 'amber' : 'neutral'} title="MODEL_MODE for new scenario runs">
            {modelMode === 'mock'
              ? 'Model mode: mock'
              : modelMode === 'live'
                ? 'Model mode: live (Grok)'
                : `Model mode: ${modelMode}`}
          </Badge>
          {usingDevPglite && (
            <Badge tone="sky" title="RECOVERIQ_DEV_PGLITE=1: in-memory database, resets when the dev server restarts">
              In-memory dev database
            </Badge>
          )}
        </div>
      </div>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="card p-4">
          <p className="label-caps">Recovered revenue</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight text-emerald-300">{formatPaise(summary.recoveredRevenuePaise)}</p>
          <p className="mt-1 text-[11px] text-zinc-500">
            {summary.byClassification.recovered} case(s) paid by a committed recovery retry.
          </p>
        </div>
        <div className="card p-4">
          <p className="label-caps">Recovery rate</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight text-zinc-100">{recoveryRate}</p>
          <p className="mt-1 text-[11px] text-zinc-500">
            {summary.byClassification.recovered} recovered of {summary.closedCases} closed case(s).
          </p>
        </div>
        <div className="card p-4">
          <p className="label-caps">External / excluded</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight text-sky-300">{externallyRecovered} / {excluded}</p>
          <p className="mt-1 text-[11px] text-zinc-500">
            Externally recovered {formatPaise(summary.externallyRecoveredRevenuePaise)}; already-paid cases are excluded from the rate.
          </p>
        </div>
        <div className="card p-4">
          <p className="label-caps">Needs attention</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight text-amber-300">{summary.awaitingReviewCases + summary.blockedCases}</p>
          <p className="mt-1 text-[11px] text-zinc-500">
            {summary.awaitingReviewCases} awaiting human review · {summary.blockedCases} held.
          </p>
        </div>
      </section>

      <section className="card p-4 sm:p-5">
        <h2 className="text-sm font-semibold text-zinc-100">AI recommends. Deterministic code decides.</h2>
        <p className="mt-1 max-w-3xl text-xs leading-relaxed text-zinc-400">
          RecoverIQ proposes recovery actions for failed subscription payments. A deterministic nine-rule policy kernel
          checks every proposal before anything can proceed. High-value concessions need a human approval grant bound to
          the exact action terms. Safe commit and the dispatcher execute only verified, approved actions, once.
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ['1 · Research', 'Deterministic read tools build an evidence dossier.'],
            ['2 · Recommend', 'The model proposes actions from cited evidence only.'],
            ['3 · Decide', 'The policy kernel passes, rejects, holds or requires approval.'],
            ['4 · Execute', 'Human-approved actions are committed safely and dispatched once.'],
          ].map(([title, text]) => (
            <div key={title} className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
              <div className="text-xs font-semibold text-zinc-100">{title}</div>
              <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">{text}</p>
            </div>
          ))}
        </div>
      </section>

      <ScenarioLauncher modelMode={modelMode} />

      <section className="card overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3 sm:px-5">
          <div>
            <h2 className="text-sm font-semibold tracking-tight text-zinc-100">All cases</h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Newest first. {cases.length} case{cases.length === 1 ? '' : 's'} in this database.
            </p>
          </div>
        </div>

        {cases.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-sm font-medium text-zinc-300">No cases yet</p>
            <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-zinc-500">
              Run scenario 2 or scenario 3 above, or seed the database with{' '}
              <code className="rounded bg-zinc-800 px-1 py-0.5 font-mono text-[11px] text-zinc-300">npm run db:seed</code>.
              Seeded historical cases will appear here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-zinc-800">
              <thead className="bg-zinc-950/50">
                <tr>
                  {['Case', 'Customer', 'Invoice', 'Scenario', 'Status', 'Classification', 'Actions', ''].map(
                    (header) => (
                      <th
                        key={header}
                        scope="col"
                        className="whitespace-nowrap px-4 py-2 text-left text-[11px] font-semibold uppercase tracking-wider text-zinc-500"
                      >
                        {header}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {cases.map((caseItem) => (
                  <tr key={caseItem.id} className="transition-colors hover:bg-zinc-900/40">
                    <td className="whitespace-nowrap px-4 py-3 align-top">
                      <Link
                        to="/cases/$caseId"
                        params={{ caseId: caseItem.id }}
                        className="font-mono text-xs font-medium text-emerald-300 underline-offset-2 hover:underline"
                      >
                        {caseItem.id}
                      </Link>
                      <div className="mt-0.5 text-[11px] text-zinc-500">{caseItem.createdAt}</div>
                    </td>
                    <td className="px-4 py-3 align-top">
                      <div className="text-xs font-medium text-zinc-200">{caseItem.customerName}</div>
                      <div className="mt-0.5 font-mono text-[11px] text-zinc-500">{caseItem.customerId}</div>
                    </td>
                    <td className="px-4 py-3 align-top">
                      <div className="font-mono text-[11px] text-zinc-300">{caseItem.invoiceId}</div>
                      <div className="mt-0.5 text-xs font-medium text-zinc-200">
                        {formatPaise(caseItem.amountPaise)}
                      </div>
                    </td>
                    <td className="px-4 py-3 align-top text-xs text-zinc-300">
                      {scenarioLabel(caseItem.scenarioKey)}
                      {caseItem.injectedUnsafe && (
                        <div className="mt-1">
                          <Badge tone="red">Injection (demo)</Badge>
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 align-top">
                      <StatusBadge status={caseItem.status} />
                      {caseItem.closeReason && (
                        <div className="mt-1 text-[11px] text-zinc-500">
                          {closeReasonLabel(caseItem.closeReason)}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 align-top">
                      {caseItem.closeReason ? (
                        <CloseReasonBadge reason={caseItem.closeReason} />
                      ) : (
                        <span className="text-[11px] text-zinc-600">Assigned on close</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 align-top text-[11px] text-zinc-400">
                      {caseItem.actionCount} proposed
                      <div className="text-zinc-500">
                        {caseItem.approvedCount} approved · {caseItem.rejectedCount} rejected
                      </div>
                      {caseItem.openTaskCount > 0 && (
                        <div className="mt-1 text-amber-300">{caseItem.openTaskCount} open task(s)</div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 align-top">
                      <Link
                        to="/cases/$caseId"
                        params={{ caseId: caseItem.id }}
                        className="inline-flex rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 transition-colors hover:border-zinc-500 hover:text-zinc-50"
                      >
                        Open case →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function HomePending() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading cases">
      <div className="h-8 w-40 animate-pulse rounded-lg bg-zinc-800" />
      <div className="card h-44 animate-pulse" />
      <div className="card h-64 animate-pulse" />
      <p className="text-center text-xs text-zinc-500">Loading cases…</p>
    </div>
  );
}

function HomeError({ error }: { error: unknown }) {
  return (
    <div className="card mx-auto max-w-xl p-6">
      <p className="label-caps text-rose-300">Failed to load cases</p>
      <h1 className="mt-2 text-lg font-semibold text-zinc-100">The case list could not be loaded</h1>
      <p className="mt-2 break-words rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs leading-relaxed text-rose-200">
        {error instanceof Error ? error.message : String(error)}
      </p>
      <p className="mt-3 text-xs leading-relaxed text-zinc-400">
        Check that <code className="rounded bg-zinc-800 px-1 py-0.5 font-mono text-[11px]">DATABASE_URL</code> is set
        and the schema is migrated and seeded. For a local in-memory demo, set{' '}
        <code className="rounded bg-zinc-800 px-1 py-0.5 font-mono text-[11px]">RECOVERIQ_DEV_PGLITE=1</code>.
      </p>
    </div>
  );
}
