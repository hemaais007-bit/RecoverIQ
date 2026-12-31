import type { ReactNode } from 'react';
import type { ActionSource } from '../domain/types.ts';
import type { ModelBadge } from '../domain/labels.ts';
import {
  closeReasonLabel,
  outcomeLabel,
  sourceLabel,
  statusLabel,
} from '../domain/labels.ts';

export type Tone = 'neutral' | 'green' | 'amber' | 'red' | 'sky' | 'violet';

const TONE_CLASSES: Record<Tone, string> = {
  neutral: 'border-zinc-700 bg-zinc-800/60 text-zinc-300',
  green: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  amber: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  red: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  sky: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  violet: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
};

export function Badge({
  children,
  tone = 'neutral',
  title,
}: {
  children: ReactNode;
  tone?: Tone;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4 ${TONE_CLASSES[tone]}`}
    >
      {children}
    </span>
  );
}

export function statusTone(status: string): Tone {
  switch (status) {
    case 'approved':
    case 'committed':
    case 'dispatched':
    case 'pass':
    case 'recovered':
    case 'resolved':
      return 'green';
    case 'pending':
    case 'awaiting_review':
    case 'approval_required':
    case 'held':
    case 'open_review':
      return 'amber';
    case 'rejected':
    case 'reject':
    case 'fail':
    case 'needs_reconciliation':
    case 'not_recovered':
    case 'failed':
    case 'dispatch_failed':
    case 'data_hold':
      return 'red';
    case 'open':
      return 'sky';
    case 'externally_recovered':
      return 'sky';
    default:
      return 'neutral';
  }
}

export function StatusBadge({ status }: { status: string }) {
  return (
    <Badge tone={statusTone(status)} title={status}>
      {statusLabel(status)}
    </Badge>
  );
}

export function OutcomeBadge({ outcome }: { outcome: string }) {
  return <Badge tone={statusTone(outcome)}>{outcomeLabel(outcome)}</Badge>;
}

export function SourceBadge({ source }: { source: ActionSource }) {
  const tone: Tone = source === 'injected' ? 'red' : source === 'mock' ? 'amber' : source === 'grok' ? 'violet' : 'neutral';
  return (
    <Badge tone={tone} title={`Action source: ${source}`}>
      {sourceLabel(source)}
    </Badge>
  );
}

export function ModelBadgeView({ badge, text }: { badge: ModelBadge; text: string }) {
  const tone: Tone = badge === 'mock' ? 'amber' : badge === 'grok' ? 'violet' : badge === 'injected' ? 'red' : 'neutral';
  return (
    <Badge tone={tone} title="Which model produced the recommendations on this case (never auto-selected)">
      {text}
    </Badge>
  );
}

export function CloseReasonBadge({ reason }: { reason: string | null }) {
  return (
    <Badge tone={statusTone(reason ?? '')} title={reason ?? 'open'}>
      {closeReasonLabel(reason)}
    </Badge>
  );
}
