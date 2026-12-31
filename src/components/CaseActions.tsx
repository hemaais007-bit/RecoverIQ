import { useState } from 'react';
import { useRouter } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import {
  advanceSimClockFn,
  commitCaseFn,
  markInvoicePaidFn,
  reconcileActionFn,
} from '../server/functions.ts';
import { closeReasonLabel, statusLabel } from '../domain/labels.ts';

export interface ReconcileTarget {
  id: string;
  label: string;
}

export interface CaseActionsProps {
  caseId: string;
  invoiceId: string;
  canCommit: boolean;
  commitBlockedReason: string | null;
  canMarkPaid: boolean;
  canAdvanceClock: boolean;
  reconcileTargets: ReconcileTarget[];
}

type Notice = { tone: 'ok' | 'error'; text: string };

export function CaseActions(props: CaseActionsProps) {
  const router = useRouter();
  const commitFn = useServerFn(commitCaseFn);
  const markPaidFn = useServerFn(markInvoicePaidFn);
  const reconcileFn = useServerFn(reconcileActionFn);
  const advanceFn = useServerFn(advanceSimClockFn);
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const busy = pending !== null;

  async function refresh() {
    await router.invalidate();
  }

  async function onCommit() {
    setPending('commit');
    setNotice(null);
    try {
      const result = await commitFn({ data: { caseId: props.caseId } });
      if (!result.ok) {
        setNotice({ tone: 'error', text: result.error });
        return;
      }
      const data = result.data;
      const queued = data.commitResults.filter((entry) => entry.status === 'queued').length;
      const outcomes = data.commitResults
        .filter((entry) => entry.status !== 'queued')
        .map((entry) => entry.status.replaceAll('_', ' '));
      setNotice({
        tone: 'ok',
        text:
          `Safe commit processed ${data.commitResults.length} approved action(s): ${queued} queued` +
          (outcomes.length > 0 ? `, ${outcomes.join(', ')}` : '') +
          `. Dispatcher: ${data.dispatch.dispatched.length} dispatched, ${data.dispatch.cancelled.length} cancelled, ` +
          `${data.dispatch.skippedNotDue.length} retries not due yet, ${data.dispatch.needsReconciliation.length} need reconciliation, ${data.dispatch.held.length} held. ` +
          `Case: ${statusLabel(data.caseStatus)}${data.closeReason ? ` — ${closeReasonLabel(data.closeReason)}` : ''}.`,
      });
      await refresh();
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setPending(null);
    }
  }

  async function onCustomerPaid() {
    setPending('paid');
    setNotice(null);
    try {
      const result = await markPaidFn({ data: { invoiceId: props.invoiceId } });
      if (!result.ok) {
        setNotice({ tone: 'error', text: result.error });
        return;
      }
      const data = result.data;
      setNotice({
        tone: 'ok',
        text: data.alreadyPaid
          ? 'Invoice was already marked paid. No further actions were cancelled.'
          : `Invoice ${data.invoice.id} marked paid. Cancelled ${data.cancelled.cancelledActionIds.length} action(s), ${data.cancelled.cancelledOutboxIds.length} outbox entr${data.cancelled.cancelledOutboxIds.length === 1 ? 'y' : 'ies'} and ${data.cancelled.cancelledTaskIds.length} open task(s). Nothing was sent.`,
      });
      await refresh();
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setPending(null);
    }
  }

  async function onAdvanceClock() {
    setPending('advance');
    setNotice(null);
    try {
      const result = await advanceFn();
      if (!result.ok) {
        setNotice({ tone: 'error', text: result.error });
        return;
      }
      const data = result.data;
      setNotice({
        tone: 'ok',
        text: `Simulated clock advanced ${data.days} days to ${data.now}. Dispatcher: ${data.dispatch.dispatched.length} dispatched, ${data.dispatch.skippedNotDue.length} retries not due yet, ${data.dispatch.cancelled.length} cancelled, ${data.dispatch.needsReconciliation.length} need reconciliation.`,
      });
      await refresh();
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setPending(null);
    }
  }

  async function onReconcile(actionId: string) {
    setPending(`reconcile:${actionId}`);
    setNotice(null);
    try {
      const result = await reconcileFn({ data: { actionId } });
      if (!result.ok) {
        setNotice({ tone: 'error', text: result.error });
        return;
      }
      const data = result.data;
      setNotice({
        tone: data.status === 'unresolved' || data.status === 'needs_reconciliation' ? 'error' : 'ok',
        text: `Reconcile ${actionId}: ${data.status.replaceAll('_', ' ')} — ${data.detail}`,
      });
      await refresh();
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="w-full max-w-md lg:w-auto">
      <div className="card flex flex-col gap-2 p-3">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onCommit}
            disabled={busy || !props.canCommit}
            title={props.canCommit ? 'Safe commit every approved action, then run the dispatcher' : props.commitBlockedReason ?? undefined}
            className="inline-flex items-center justify-center rounded-lg bg-emerald-500 px-3 py-2 text-sm font-semibold text-emerald-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            {pending === 'commit' ? 'Committing…' : 'Commit approved actions'}
          </button>
          <button
            type="button"
            onClick={onAdvanceClock}
            disabled={busy || !props.canAdvanceClock}
            title="Advance the simulated clock 3 days and run the dispatcher so due retries execute"
            className="inline-flex items-center justify-center rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm font-medium text-zinc-200 transition-colors hover:border-zinc-500 disabled:cursor-not-allowed disabled:border-zinc-800 disabled:bg-zinc-900 disabled:text-zinc-600"
          >
            {pending === 'advance' ? 'Advancing…' : 'Advance 3 days'}
          </button>
          <button
            type="button"
            onClick={onCustomerPaid}
            disabled={busy || !props.canMarkPaid}
            title={props.canMarkPaid ? 'Simulate the customer paying this invoice before commit; everything pending is cancelled' : 'Invoice is no longer open'}
            className="inline-flex items-center justify-center rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-sm font-medium text-sky-200 transition-colors hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:border-zinc-800 disabled:bg-zinc-900 disabled:text-zinc-600"
          >
            {pending === 'paid' ? 'Marking paid…' : 'Customer just paid'}
          </button>
        </div>
        {props.reconcileTargets.length > 0 && (
          <div className="flex flex-col gap-1.5 border-t border-zinc-800 pt-2">
            <span className="label-caps">Needs reconciliation</span>
            {props.reconcileTargets.map((target) => (
              <button
                key={target.id}
                type="button"
                onClick={() => onReconcile(target.id)}
                disabled={busy}
                className="inline-flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-left text-xs text-amber-200 transition-colors hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="truncate">{pending === `reconcile:${target.id}` ? 'Reconciling…' : 'Reconcile'} {target.label}</span>
              </button>
            ))}
          </div>
        )}
        {!props.canCommit && props.commitBlockedReason && (
          <p className="text-[11px] leading-relaxed text-zinc-500">{props.commitBlockedReason}</p>
        )}
        {notice && (
          <div
            role={notice.tone === 'error' ? 'alert' : 'status'}
            className={`rounded-lg border px-3 py-2 text-xs leading-relaxed ${
              notice.tone === 'error'
                ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
            }`}
          >
            {notice.text}
          </div>
        )}
      </div>
    </div>
  );
}
