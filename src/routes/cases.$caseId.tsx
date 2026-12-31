import { Link, createFileRoute, notFound } from '@tanstack/react-router';
import { getCaseDetailFn } from '../server/functions.ts';
import { CaseDetailView } from '../components/CaseDetailView.tsx';

export const Route = createFileRoute('/cases/$caseId')({
  loader: async ({ params }) => {
    const detail = await getCaseDetailFn({ data: { caseId: params.caseId } });
    if (!detail) throw notFound();
    return detail;
  },
  pendingComponent: CasePending,
  errorComponent: CaseError,
  notFoundComponent: CaseNotFound,
  component: CaseDetailPage,
});

function CaseDetailPage() {
  const detail = Route.useLoaderData();
  return (
    <div data-theme="dark" style={{ colorScheme: 'dark' }} className="rounded-2xl border border-[#293750] bg-[#0B1020] p-4 text-[#F8FAFC] shadow-[0_24px_60px_-30px_rgba(0,0,0,0.65)] sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#293750] pb-3">
        <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#A8B9D5]">
          Full case workspace · policy checks, approvals, ledger and trace
        </p>
        <Link to="/queue" className="text-[11px] font-medium text-[#60A5FA] hover:underline">
          ← Back to Recovery Queue
        </Link>
      </div>
      <CaseDetailView detail={detail} />
    </div>
  );
}

function CasePending() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Loading case">
      <div className="shimmer h-16 w-2/3 rounded-xl" />
      <div className="shimmer h-28 rounded-2xl" />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="shimmer h-40 rounded-2xl" />
        <div className="shimmer h-40 rounded-2xl" />
        <div className="shimmer h-40 rounded-2xl" />
      </div>
      <div className="shimmer h-64 rounded-2xl" />
    </div>
  );
}

function CaseError({ error }: { error: unknown }) {
  return (
    <div className="panel mx-auto max-w-xl p-6">
      <p className="label-caps text-[var(--critical)]">Failed to load case</p>
      <h1 className="mt-2 text-lg font-semibold text-[var(--text)]">This case could not be loaded</h1>
      <p className="mt-2 break-words rounded-lg border border-[color-mix(in_srgb,var(--critical)_30%,transparent)] bg-[var(--critical-soft)] px-3 py-2 text-xs leading-relaxed text-[var(--critical)]">
        {error instanceof Error ? error.message : String(error)}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Link to="/queue" className="btn btn-secondary btn-sm">
          ← Back to Recovery Queue
        </Link>
      </div>
    </div>
  );
}

function CaseNotFound() {
  return (
    <div className="panel mx-auto max-w-lg p-6 text-center">
      <p className="label-caps">Not found</p>
      <h1 className="mt-2 text-lg font-semibold text-[var(--text)]">Case not found</h1>
      <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
        This case does not exist in the current database. It may have been cleared by a demo reset.
      </p>
      <Link to="/queue" className="btn btn-primary mt-4">
        Back to Recovery Queue
      </Link>
    </div>
  );
}
