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
  return <CaseDetailView detail={detail} />;
}

function CasePending() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Loading case">
      <div className="h-16 w-2/3 animate-pulse rounded-lg bg-zinc-800/70" />
      <div className="card h-28 animate-pulse" />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="card h-40 animate-pulse" />
        <div className="card h-40 animate-pulse" />
        <div className="card h-40 animate-pulse" />
      </div>
      <div className="card h-64 animate-pulse" />
      <p className="text-center text-xs text-zinc-500">Loading case…</p>
    </div>
  );
}

function CaseError({ error }: { error: unknown }) {
  return (
    <div className="card mx-auto max-w-xl p-6">
      <p className="label-caps text-rose-300">Failed to load case</p>
      <h1 className="mt-2 text-lg font-semibold text-zinc-100">This case could not be loaded</h1>
      <p className="mt-2 break-words rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs leading-relaxed text-rose-200">
        {error instanceof Error ? error.message : String(error)}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Link
          to="/"
          className="inline-flex rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-500"
        >
          ← Back to cases
        </Link>
      </div>
    </div>
  );
}

function CaseNotFound() {
  return (
    <div className="card mx-auto max-w-lg p-6 text-center">
      <p className="label-caps">Not found</p>
      <h1 className="mt-2 text-lg font-semibold text-zinc-100">Case not found</h1>
      <p className="mt-1 text-xs leading-relaxed text-zinc-400">
        This case does not exist in the current database. It may have been cleared by a demo reset.
      </p>
      <Link
        to="/"
        className="mt-4 inline-flex rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-500"
      >
        Back to cases
      </Link>
    </div>
  );
}
