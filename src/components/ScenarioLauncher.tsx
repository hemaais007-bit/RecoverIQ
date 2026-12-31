import { useState } from 'react';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import {
  AlertTriangle,
  BadgeIndianRupee,
  Clock3,
  CreditCard,
  Play,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Tag,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { resetDemoFn, runScenarioFn } from '../server/functions.ts';
import { closeReasonLabel } from '../domain/labels.ts';
import type { ScenarioKey } from '../domain/scenarios.ts';
import { Modal, Pill } from './ui.tsx';

interface ScenarioCard {
  key: ScenarioKey;
  title: string;
  tag: string;
  tone: 'primary' | 'violet' | 'success' | 'warning' | 'danger' | 'cyan';
  icon: LucideIcon;
  description: string;
}

const SCENARIO_CARDS: ScenarioCard[] = [
  {
    key: 'stolen_card',
    title: 'Scenario 2 — Stolen card',
    tag: 'Policy guardrail',
    tone: 'danger',
    icon: ShieldAlert,
    description:
      'With unsafe injection on, a retry and a discount on a stolen card are rejected by the policy kernel. Round 2 proposes a card-update message and a human review task.',
  },
  {
    key: 'already_paid',
    title: 'Scenario 3 — Already paid',
    tag: 'Pre-commit cancel',
    tone: 'cyan',
    icon: BadgeIndianRupee,
    description:
      'The pipeline approves a retry and reminder. Before committing, press “Customer just paid” on the case screen to cancel everything and close as already paid.',
  },
  {
    key: 'insufficient_funds',
    title: 'Scenario 1 — Insufficient funds',
    tag: 'Retry',
    tone: 'success',
    icon: CreditCard,
    description:
      'Good payment history, then insufficient funds: a retry is scheduled in 3 days with one reminder. Commit and advance the simulated clock to see the retry charge.',
  },
  {
    key: 'discount_already_used',
    title: 'Scenario 4 — Discount already used',
    tag: 'Concession limit',
    tone: 'warning',
    icon: Tag,
    description:
      'A 10% discount was already committed for this customer. A second discount is blocked; pause, downgrade or human review are suggested instead.',
  },
  {
    key: 'high_value_review',
    title: 'Scenario 5 — High-value approval',
    tag: 'Human approval',
    tone: 'violet',
    icon: Sparkles,
    description:
      'An enterprise invoice: the policy kernel requires human approval for any concession. Approve or reject on the Approvals screen, then commit and advance the clock.',
  },
];

export function ScenarioLauncher({ modelMode }: { modelMode: string }) {
  const router = useRouter();
  const navigate = useNavigate();
  const runFn = useServerFn(runScenarioFn);
  const resetFn = useServerFn(resetDemoFn);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [injectUnsafe, setInjectUnsafe] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);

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
        setNotice(`Scenario run closed the case immediately (${closeReasonLabel(data.closeReason)}). Opening case ${data.caseId}…`);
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
    setResetOpen(false);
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
    <section className="panel">
      <div className="flex flex-col gap-3 border-b border-[var(--border)] px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text)]">Run a demo scenario</h2>
            <Pill tone="neutral">Simulated · no live transactions</Pill>
          </div>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[var(--muted)]">
            Each scenario runs the existing pipeline on stored test data. Open the case to inspect evidence, policy
            checks, approvals and the before/after ledger.
          </p>
        </div>
        <button type="button" onClick={() => setResetOpen(true)} disabled={busy} className="btn btn-secondary btn-sm shrink-0 self-start sm:self-auto">
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          {pending === 'reset' ? 'Resetting…' : 'Reset demo data'}
        </button>
      </div>

      <div className="px-4 py-4 sm:px-5">
        {modelMode === 'unset' && (
          <p className="mb-4 rounded-xl border border-[color-mix(in_srgb,var(--warning)_32%,transparent)] bg-[var(--warning-soft)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--warning)]">
            MODEL_MODE is not set. The deterministic pipeline still runs, but new cases stop with a
            <span className="font-mono"> model_not_configured </span>hold instead of receiving recommendations. Set
            <span className="font-mono"> MODEL_MODE=mock </span>for the offline demo, or
            <span className="font-mono"> MODEL_MODE=live </span>with XAI_API_KEY for Grok.
          </p>
        )}

        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {SCENARIO_CARDS.map((card) => {
            const Icon = card.icon;
            const isStolenCard = card.key === 'stolen_card';
            return (
              <article
                key={card.key}
                className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-4 transition-colors hover:border-[var(--border-strong)]"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--surface)] text-[var(--primary)] ring-1 ring-[var(--border)]">
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <Pill tone={card.tone}>{card.tag}</Pill>
                  </div>
                  <h3 className="mt-2.5 text-[13px] font-semibold tracking-tight text-[var(--text)]">{card.title}</h3>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">{card.description}</p>
                  {isStolenCard && (
                    <label className="mt-3 inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--text)]">
                      <input
                        type="checkbox"
                        checked={injectUnsafe}
                        onChange={(event) => setInjectUnsafe(event.target.checked)}
                        className="h-3.5 w-3.5 accent-[var(--critical)]"
                      />
                      Inject unsafe recommendation (demo)
                    </label>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => run(card.key, isStolenCard ? injectUnsafe : undefined)}
                  disabled={busy}
                  className="btn btn-secondary btn-sm w-full"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  {pending === card.key
                    ? 'Running scenario…'
                    : isStolenCard
                      ? injectUnsafe
                        ? 'Run scenario 2 (unsafe injection on)'
                        : 'Run scenario 2 (clean)'
                      : 'Run scenario'}
                </button>
              </article>
            );
          })}

          <article className="flex flex-col justify-between gap-3 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)] p-4">
            <div>
              <div className="flex items-start justify-between gap-2">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--warning-soft)] text-[var(--warning)]">
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                </span>
                <Pill tone="warning">Fault injection</Pill>
              </div>
              <h3 className="mt-2.5 text-[13px] font-semibold tracking-tight text-[var(--text)]">Billing timeout — fault demo</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
                A separate fault-injection demo, not Scenario 5. A billing read tool times out. The case is held and the
                failure is recorded; nothing is invented.
              </p>
            </div>
            <button type="button" onClick={() => run('billing_timeout', undefined)} disabled={busy} className="btn btn-secondary btn-sm w-full">
              <Clock3 className="h-3.5 w-3.5" aria-hidden="true" />
              {pending === 'billing_timeout' ? 'Running…' : 'Run billing timeout demo'}
            </button>
          </article>
        </div>

        {notice && (
          <p role="status" className="mt-3 rounded-xl border border-[color-mix(in_srgb,var(--success)_30%,transparent)] bg-[var(--success-soft)] px-3.5 py-2.5 text-xs text-[var(--success)]">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-3 rounded-xl border border-[color-mix(in_srgb,var(--critical)_30%,transparent)] bg-[var(--critical-soft)] px-3.5 py-2.5 text-xs text-[var(--critical)]">
            {error}
          </p>
        )}
      </div>

      <Modal
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        title="Reset demo data?"
        description="This returns the database to the deterministic seed. Every scenario run, approval, commit and audit event from this session will be removed."
        tone="danger"
        footer={
          <>
            <button type="button" onClick={() => setResetOpen(false)} className="btn btn-secondary btn-sm">
              Cancel
            </button>
            <button type="button" onClick={() => void onReset()} className="btn btn-danger btn-sm">
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset demo data
            </button>
          </>
        }
      />
    </section>
  );
}
