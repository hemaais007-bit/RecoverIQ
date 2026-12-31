import { useState } from 'react';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { resetDemoFn, runScenarioFn } from '../server/functions.ts';
import { closeReasonLabel } from '../domain/labels.ts';
import type { ScenarioKey } from '../domain/scenarios.ts';

export function ScenarioLauncher({ modelMode }: { modelMode: string }) {
  const router = useRouter();
  const navigate = useNavigate();
  const runFn = useServerFn(runScenarioFn);
  const resetFn = useServerFn(resetDemoFn);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [injectUnsafe, setInjectUnsafe] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);

  const busy = pending !== null;

  async function run(scenarioKey: ScenarioKey, inject?: boolean) {
    setPending(scenarioKey);
    setError(null);
    setNotice(null);
    try {
      const result = await runFn({ data: { scenarioKey, injectUnsafe: inject } });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const data = result.data;
      if (data.status === 'closed') {
        setNotice(
          `Scenario run closed the case immediately (${closeReasonLabel(data.closeReason)}). Opening case ${data.caseId}…`,
        );
      }
      await router.invalidate();
      await navigate({ to: '/cases/$caseId', params: { caseId: data.caseId } });
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    } finally {
      setPending(null);
    }
  }

  async function onReset() {
    setPending('reset');
    setError(null);
    setNotice(null);
    try {
      const result = await resetFn();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setNotice('Demo data reset to the seeded baseline.');
      await router.invalidate();
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    } finally {
      setPending(null);
    }
  }

  return (
    <section className="card p-4 sm:p-5">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">Run a demo scenario</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            All five scenarios are available. Run any scenario, inspect the case, then commit approved actions when ready.
          </p>
        </div>
        <button
          type="button"
          onClick={onReset}
          disabled={busy}
          className="mt-2 shrink-0 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-500 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50 sm:mt-0"
        >
          {pending === 'reset' ? 'Resetting…' : 'Reset demo data'}
        </button>
      </div>

      {modelMode === 'unset' && (
        <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
          MODEL_MODE is not set. The deterministic pipeline still runs, but new cases stop with a
          model_not_configured hold instead of receiving AI recommendations. Set MODEL_MODE=mock for
          a full offline demo, or MODEL_MODE=live with XAI_API_KEY for Grok.
        </p>
      )}

      <div className="mt-4 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        <div className="flex flex-col justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/50 p-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-zinc-100">Scenario 2 — Stolen card</span>
              <span className="rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-300">
                Demo
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
              With the unsafe injection on, round 1 proposes a retry and a discount on a stolen card
              and is rejected by the policy kernel. Round 2 proposes a card-update message plus a
              human review task.
            </p>
            <label className="mt-3 inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
              <input
                type="checkbox"
                checked={injectUnsafe}
                onChange={(event) => setInjectUnsafe(event.target.checked)}
                className="h-3.5 w-3.5 accent-rose-500"
              />
              Inject unsafe recommendation (demo)
            </label>
          </div>
          <button
            type="button"
            onClick={() => run('stolen_card', injectUnsafe)}
            disabled={busy}
            className="inline-flex items-center justify-center rounded-lg bg-zinc-100 px-3 py-2 text-sm font-semibold text-zinc-900 transition-colors hover:bg-white disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            {pending === 'stolen_card' ? 'Running scenario…' : injectUnsafe ? 'Run scenario 2 (unsafe injection on)' : 'Run scenario 2 (clean)'}
          </button>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/50 p-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-zinc-100">Scenario 3 — Already paid</span>
              <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-300">
                Pre-commit
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
              The pipeline approves a retry and a payment reminder. Before committing anything, press
              “Customer just paid” on the case screen: every action and outbox entry is cancelled
              and the case closes as already paid.
            </p>
          </div>
          <button
            type="button"
            onClick={() => run('already_paid')}
            disabled={busy}
            className="inline-flex items-center justify-center rounded-lg bg-zinc-100 px-3 py-2 text-sm font-semibold text-zinc-900 transition-colors hover:bg-white disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            {pending === 'already_paid' ? 'Running scenario…' : 'Run scenario 3'}
          </button>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/50 p-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-zinc-100">Scenario 1 — Insufficient funds</span>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-300">
                Retry
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
              Good payment history, then insufficient funds: a retry is scheduled in 3 days with one payment
              reminder. Commit and advance the simulated clock to see the retry charge and recovery.
            </p>
          </div>
          <button
            type="button"
            onClick={() => run('insufficient_funds')}
            disabled={busy}
            className="inline-flex items-center justify-center rounded-lg bg-zinc-100 px-3 py-2 text-sm font-semibold text-zinc-900 transition-colors hover:bg-white disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            {pending === 'insufficient_funds' ? 'Running scenario…' : 'Run scenario 1'}
          </button>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/50 p-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-zinc-100">Scenario 4 — Discount already used</span>
              <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-300">
                Concession
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
              A 10% discount was already committed on this customer. A second discount is blocked by policy;
              pause, downgrade or human review are suggested instead. Concession history is shown on the case.
            </p>
          </div>
          <button
            type="button"
            onClick={() => run('discount_already_used')}
            disabled={busy}
            className="inline-flex items-center justify-center rounded-lg bg-zinc-100 px-3 py-2 text-sm font-semibold text-zinc-900 transition-colors hover:bg-white disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            {pending === 'discount_already_used' ? 'Running scenario…' : 'Run scenario 4'}
          </button>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/50 p-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-zinc-100">Scenario 5 — High-value approval</span>
              <span className="rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-300">
                Approval
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
              A high-value enterprise invoice: the policy kernel requires human approval for any concession.
              Approve or reject the action on the case screen, then commit approved actions.
            </p>
          </div>
          <button
            type="button"
            onClick={() => run('high_value_review', undefined)}
            disabled={busy}
            className="inline-flex items-center justify-center rounded-lg bg-zinc-100 px-3 py-2 text-sm font-semibold text-zinc-900 transition-colors hover:bg-white disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            {pending === 'high_value_review' ? 'Running scenario…' : 'Run scenario 5'}
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2">
        <p className="text-xs text-zinc-400">
          Fault-injection demo (Stage 2): a billing read timeout holds the case and invents nothing.
        </p>
        <button
          type="button"
          onClick={() => run('billing_timeout', undefined)}
          disabled={busy}
          className="inline-flex items-center justify-center rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending === 'billing_timeout' ? 'Running…' : 'Run billing timeout'}
        </button>
      </div>

      {notice && <p role="status" className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">{notice}</p>}
      {error && <p role="alert" className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</p>}
    </section>
  );
}

