import { useEffect, type ReactNode } from 'react';
import { X, type LucideIcon } from 'lucide-react';
import { statusLabel, outcomeLabel } from '../domain/labels.ts';

export type Tone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'violet' | 'cyan';

const TONE_CLASS: Record<Tone, string> = {
  neutral: 'pill pill-neutral',
  primary: 'pill pill-primary',
  success: 'pill pill-success',
  warning: 'pill pill-warning',
  danger: 'pill pill-danger',
  violet: 'pill pill-violet',
  cyan: 'pill pill-cyan',
};

export function Pill({
  children,
  tone = 'neutral',
  className = '',
  title,
}: {
  children: ReactNode;
  tone?: Tone;
  className?: string;
  title?: string;
}) {
  return (
    <span title={title} className={`${TONE_CLASS[tone]} ${className}`}>
      {children}
    </span>
  );
}

export function statusTone(status: string): Tone {
  switch (status) {
    case 'approved':
    case 'approved_review':
    case 'committed':
    case 'dispatched':
    case 'pass':
    case 'recovered':
    case 'resolved':
    case 'succeeded':
    case 'paid':
      return 'success';
    case 'pending':
    case 'awaiting_review':
    case 'approval_required':
    case 'held':
    case 'open_review':
    case 'open':
      return 'warning';
    case 'needs_reconciliation':
    case 'rejected':
    case 'reject':
    case 'fail':
    case 'not_recovered':
    case 'failed':
    case 'dispatch_failed':
    case 'data_hold':
      return 'danger';
    case 'externally_recovered':
      return 'cyan';
    case 'cancelled':
      return 'neutral';
    default:
      return 'neutral';
  }
}

export function StatusPill({ status, label }: { status: string; label?: string }) {
  return (
    <Pill tone={statusTone(status)} title={status}>
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" aria-hidden="true" />
      {label ?? statusLabel(status)}
    </Pill>
  );
}

export function OutcomePill({ outcome }: { outcome: string }) {
  return <Pill tone={statusTone(outcome)}>{outcomeLabel(outcome)}</Pill>;
}

export function PriorityPill({ priority }: { priority: 'high' | 'medium' | 'low' }) {
  const tone: Tone = priority === 'high' ? 'danger' : priority === 'medium' ? 'warning' : 'primary';
  return <Pill tone={tone}>{priority === 'high' ? 'High' : priority === 'medium' ? 'Medium' : 'Low'}</Pill>;
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0">
        {eyebrow && <p className="label-caps">{eyebrow}</p>}
        <h1 className="mt-1 text-[1.65rem] font-semibold leading-tight tracking-[-0.025em] text-[var(--text)] sm:text-[1.9rem]">
          {title}
        </h1>
        {description && <p className="mt-1.5 max-w-3xl text-[13px] leading-relaxed text-[var(--muted)]">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function SectionCard({
  title,
  subtitle,
  action,
  children,
  className = '',
  bodyClassName = '',
}: {
  title?: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={`panel ${className}`}>
      {(title || action) && (
        <div className="flex flex-col gap-2 border-b border-[var(--border)] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5">
          <div className="min-w-0">
            {title && <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text)]">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted)]">{subtitle}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      <div className={`px-4 py-4 sm:px-5 ${bodyClassName}`}>{children}</div>
    </section>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  compact = false,
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-3)] px-4 text-center ${
        compact ? 'py-5' : 'py-9'
      }`}
    >
      {Icon && (
        <span className="mb-2.5 inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--surface-2)] text-[var(--muted)]">
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>
      )}
      <p className="text-[13px] font-semibold text-[var(--text)]">{title}</p>
      {description && <p className="mt-1 max-w-md text-xs leading-relaxed text-[var(--muted)]">{description}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function ErrorNotice({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="rounded-xl border border-[color-mix(in_srgb,var(--critical)_30%,transparent)] bg-[var(--critical-soft)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--critical)]">
      {children}
    </div>
  );
}

export function SuccessNotice({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="rounded-xl border border-[color-mix(in_srgb,var(--success)_30%,transparent)] bg-[var(--success-soft)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--success)]">
      {children}
    </div>
  );
}

export function InfoNotice({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--muted)]">
      {children}
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  tone = 'primary',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  tone?: 'primary' | 'danger';
}) {
  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-[#071021]/55 p-3 backdrop-blur-sm sm:items-center"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="panel animate-fade-up max-h-[90vh] w-full max-w-lg overflow-y-auto p-5"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-[var(--text)]">{title}</h2>
            {description && <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">{description}</p>}
          </div>
          <button type="button" onClick={onClose} className="btn btn-ghost !p-1.5" aria-label="Close dialog">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {children && <div className="mt-4 text-xs leading-relaxed text-[var(--muted)]">{children}</div>}
        {footer && (
          <div className={`mt-5 flex flex-wrap justify-end gap-2 ${tone === 'danger' ? 'text-[var(--critical)]' : ''}`}>
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function Tabs({
  tabs,
  value,
  onChange,
  className = '',
}: {
  tabs: Array<{ id: string; label: string; count?: number }>;
  value: string;
  onChange: (id: string) => void;
  className?: string;
}) {
  return (
    <div className={`no-scrollbar flex gap-1 overflow-x-auto overflow-y-hidden border-b border-[var(--border)] ${className}`} role="tablist">
      {tabs.map((tab) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={`relative inline-flex shrink-0 items-center gap-1.5 px-3 py-2.5 text-xs font-semibold transition-colors ${
              active ? 'text-[var(--primary)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
            }`}
          >
            {tab.label}
            {tab.count !== undefined && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] leading-3 ${
                  active ? 'bg-[var(--primary-soft)] text-[var(--primary)]' : 'bg-[var(--surface-2)] text-[var(--muted)]'
                }`}
              >
                {tab.count}
              </span>
            )}
            {active && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-[var(--primary)]" />}
          </button>
        );
      })}
    </div>
  );
}

export function SkeletonPage() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      <div className="shimmer h-9 w-56 rounded-xl" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {Array.from({ length: 5 }).map((_, index) => (
          <div key={index} className="shimmer h-28 rounded-2xl" />
        ))}
      </div>
      <div className="shimmer h-72 rounded-2xl" />
    </div>
  );
}
