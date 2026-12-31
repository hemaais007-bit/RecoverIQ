import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import {
  Activity,
  ArrowRight,
  BadgeCheck,
  BrainCircuit,
  Check,
  CircleAlert,
  CircleDashed,
  Database,
  FileSearch,
  GitBranch,
  Layers,
  LockKeyhole,
  MessageSquare,
  Radio,
  RefreshCw,
  Scale,
  Send,
  ShieldCheck,
  Sparkles,
  UserCheck,
  type LucideIcon,
} from 'lucide-react';
import { getCaseWorkspaceFn } from '../server/workspace-functions.ts';
import type { CaseDetailModel } from '../server/case-detail.ts';
import type { WorkspaceCase } from '../server/workspace.ts';
import { isApprovalTaskReason } from '../domain/types.ts';
import {
  actionTypeLabel,
  closeReasonLabel,
  outcomeLabel,
  scenarioLabel,
  statusLabel,
  termsSummary,
} from '../domain/labels.ts';
import { formatPaise } from '../domain/money.ts';
import { formatDateTime, humanize } from '../lib/format.ts';
import { EmptyState, ErrorNotice, PageHeader, Pill } from '../components/ui.tsx';

export const Route = createFileRoute('/agent')({
  validateSearch: (search: Record<string, unknown>): { case?: string } => ({
    case: typeof search.case === 'string' && search.case.trim() ? search.case.trim() : undefined,
  }),
  loaderDeps: ({ search }) => ({ caseId: search.case }),
  loader: async ({ deps }) => getCaseWorkspaceFn({ data: deps.caseId ? { caseId: deps.caseId } : {} }),
  pendingComponent: AgentPending,
  errorComponent: AgentError,
  component: AgentPage,
});

type StageState = 'done' | 'active' | 'pending' | 'blocked' | 'skipped';

interface WorkflowStage {
  key: string;
  label: string;
  state: StageState;
  detail: string;
  icon: LucideIcon;
}

const AGENT_STATUS_COLORS: Record<string, string> = {
  Monitoring: 'border-[#34D399]/30 bg-[#34D399]/10 text-[#34D399]',
  Investigating: 'border-[#67E8F9]/30 bg-[#67E8F9]/10 text-[#67E8F9]',
  'Awaiting Approval': 'border-[#FBBF24]/30 bg-[#FBBF24]/10 text-[#FBBF24]',
  Executing: 'border-[#60A5FA]/30 bg-[#60A5FA]/10 text-[#60A5FA]',
  Reconciling: 'border-[#A78BFA]/30 bg-[#A78BFA]/10 text-[#A78BFA]',
};

const STAGE_STYLES: Record<StageState, string> = {
  done: 'border-[#34D399]/35 bg-[#34D399]/10 text-[#34D399]',
  active: 'border-[#67E8F9]/35 bg-[#67E8F9]/10 text-[#67E8F9]',
  pending: 'border-[#293750] bg-[#1B2740] text-[#A8B9D5]',
  blocked: 'border-[#FB7185]/35 bg-[#FB7185]/10 text-[#FB7185]',
  skipped: 'border-[#293750] bg-[#121A2B] text-[#7F93B3]',
};

const STAGE_STATE_LABEL: Record<StageState, string> = {
  done: 'Verified step',
  active: 'Current step',
  pending: 'Not reached',
  blocked: 'Blocked',
  skipped: 'Not required',
};

const STAGE_ICONS: Record<string, LucideIcon> = {
  recommend: Sparkles,
  policy: Scale,
  approval: UserCheck,
  commit: LockKeyhole,
  dispatch: Send,
  reconcile: RefreshCw,
};

function deriveWorkflow(detail: CaseDetailModel, summary: WorkspaceCase | undefined): {
  stages: WorkflowStage[];
  status: string;
  statusDetail: string;
} {
  const caseInfo = detail.case;
  const researchHold = detail.traces.find((trace) => trace.step === 'research' && trace.decision === 'held');
  const modelActions = detail.actions.filter(
    (action) => action.source === 'mock' || action.source === 'grok' || action.source === 'injected',
  );
  const seedActions = detail.actions.filter((action) => action.source === 'seed');
  const latestKernel = detail.kernelDecisions[detail.kernelDecisions.length - 1];
  const openApprovalTasks = detail.reviewTasks.filter(
    (task) => task.status === 'open' && task.actionId !== null && isApprovalTaskReason(task.reason),
  );
  const approvalRequired =
    detail.kernelDecisions.some(
      (decision) => decision.outcome === 'approval_required' || decision.outcome === 'data_hold',
    ) ||
    detail.reviewTasks.some((task) => task.reason === 'approval_required' || task.reason === 'verifier_hold');
  const approvedGrant = detail.approvals.find((approval) => approval.decision === 'approved');
  const rejectedGrant = detail.approvals.find((approval) => approval.decision === 'rejected');
  const outbox = detail.actions.map((action) => action.outbox).filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const dispatched = outbox.filter((entry) => entry.status === 'dispatched');
  const queued = outbox.filter((entry) => entry.status === 'pending');
  const reconOutbox = outbox.filter((entry) => entry.status === 'needs_reconciliation');
  const cancelledOutbox = outbox.filter((entry) => entry.status === 'cancelled');
  const approvedCount = detail.actions.filter((action) => action.status === 'approved').length;
  const needsRecon = detail.actions.some((action) => action.canReconcile) || reconOutbox.length > 0;

  // 1. AI RECOMMENDS
  let recommend: WorkflowStage;
  if (modelActions.length > 0) {
    recommend = {
      key: 'recommend',
      label: 'AI recommends',
      state: 'done',
      detail: `${modelActions.length} recommendation${modelActions.length === 1 ? '' : 's'} stored from ${[...new Set(modelActions.map((action) => action.sourceLabel))].join(', ')}.`,
      icon: STAGE_ICONS.recommend!,
    };
  } else if (seedActions.length > 0) {
    recommend = {
      key: 'recommend',
      label: 'AI recommends',
      state: 'skipped',
      detail: 'Seeded historical action. No model recommendation was stored for this record.',
      icon: STAGE_ICONS.recommend!,
    };
  } else if (researchHold) {
    recommend = {
      key: 'recommend',
      label: 'AI recommends',
      state: 'blocked',
      detail: researchHold.reason ?? 'Research stopped before any recommendation.',
      icon: STAGE_ICONS.recommend!,
    };
  } else {
    recommend = {
      key: 'recommend',
      label: 'AI recommends',
      state: 'pending',
      detail: 'No stored model recommendation for this case.',
      icon: STAGE_ICONS.recommend!,
    };
  }

  // 2. POLICY EVALUATES
  let policy: WorkflowStage;
  if (latestKernel) {
    const blockedOutcome = latestKernel.outcome === 'reject' || latestKernel.outcome === 'data_hold';
    const awaiting = latestKernel.outcome === 'approval_required';
    const failureCodes = latestKernel.failures.map((failure) => failure.code);
    policy = {
      key: 'policy',
      label: 'Policy evaluates',
      state: blockedOutcome ? 'blocked' : awaiting ? 'active' : 'done',
      detail: `${detail.kernelDecisions.length} evaluation${detail.kernelDecisions.length === 1 ? '' : 's'}. Latest outcome: ${outcomeLabel(latestKernel.outcome)}${failureCodes.length > 0 ? ` (${failureCodes.join(', ')})` : ''}.`,
      icon: STAGE_ICONS.policy!,
    };
  } else {
    policy = {
      key: 'policy',
      label: 'Policy evaluates',
      state: caseInfo.status === 'held' || researchHold ? 'blocked' : 'pending',
      detail: caseInfo.status === 'held' || researchHold ? 'Not reached: case was held before policy evaluation.' : 'No policy evaluation has been stored yet.',
      icon: STAGE_ICONS.policy!,
    };
  }

  // 3. HUMAN APPROVAL
  let approval: WorkflowStage;
  if (openApprovalTasks.length > 0) {
    approval = {
      key: 'approval',
      label: 'Human approval',
      state: 'active',
      detail: `${openApprovalTasks.length} approval task${openApprovalTasks.length === 1 ? '' : 's'} waiting for a human decision.`,
      icon: STAGE_ICONS.approval!,
    };
  } else if (approvedGrant) {
    approval = {
      key: 'approval',
      label: 'Human approval',
      state: 'done',
      detail: `Approval grant ${approvedGrant.id} recorded by ${approvedGrant.decidedBy}.`,
      icon: STAGE_ICONS.approval!,
    };
  } else if (rejectedGrant && !approvedGrant) {
    approval = {
      key: 'approval',
      label: 'Human approval',
      state: 'blocked',
      detail: `Human rejected the request. Grant ${rejectedGrant.id} recorded by ${rejectedGrant.decidedBy}.`,
      icon: STAGE_ICONS.approval!,
    };
  } else if (approvalRequired) {
    approval = {
      key: 'approval',
      label: 'Human approval',
      state: 'active',
      detail: 'Policy requires human approval; no approval grant is stored yet.',
      icon: STAGE_ICONS.approval!,
    };
  } else if (detail.kernelDecisions.length > 0) {
    approval = {
      key: 'approval',
      label: 'Human approval',
      state: 'skipped',
      detail: 'Not required by the stored policy outcomes.',
      icon: STAGE_ICONS.approval!,
    };
  } else {
    approval = {
      key: 'approval',
      label: 'Human approval',
      state: 'skipped',
      detail: 'No approval task was created for this case.',
      icon: STAGE_ICONS.approval!,
    };
  }

  // 4. SAFE COMMIT
  let commit: WorkflowStage;
  if (outbox.length > 0) {
    commit = {
      key: 'commit',
      label: 'Safe commit',
      state: 'done',
      detail: `${outbox.length} approved action${outbox.length === 1 ? '' : 's'} committed to the outbox.`,
      icon: STAGE_ICONS.commit!,
    };
  } else if (detail.capabilities.canCommit) {
    commit = {
      key: 'commit',
      label: 'Safe commit',
      state: 'active',
      detail: `${approvedCount} approved action${approvedCount === 1 ? '' : 's'} waiting for explicit safe commit. Nothing has executed yet.`,
      icon: STAGE_ICONS.commit!,
    };
  } else if (caseInfo.status === 'closed') {
    commit = {
      key: 'commit',
      label: 'Safe commit',
      state: 'skipped',
      detail: 'No approved action was committed for this closed case.',
      icon: STAGE_ICONS.commit!,
    };
  } else {
    commit = {
      key: 'commit',
      label: 'Safe commit',
      state: 'pending',
      detail: caseInfo.status === 'awaiting_review' || caseInfo.status === 'held' ? 'Not reached: case is blocked before commit.' : 'No approved action is waiting to be committed.',
      icon: STAGE_ICONS.commit!,
    };
  }

  // 5. DISPATCH
  let dispatch: WorkflowStage;
  if (outbox.length === 0) {
    dispatch = {
      key: 'dispatch',
      label: 'Dispatch',
      state: 'skipped',
      detail: 'No outbox entry exists, so no dispatch has run.',
      icon: STAGE_ICONS.dispatch!,
    };
  } else if (reconOutbox.length > 0) {
    dispatch = {
      key: 'dispatch',
      label: 'Dispatch',
      state: 'blocked',
      detail: `${reconOutbox.length} outbox entr${reconOutbox.length === 1 ? 'y' : 'ies'} need reconciliation after dispatch.`,
      icon: STAGE_ICONS.dispatch!,
    };
  } else if (dispatched.length > 0 && queued.length === 0) {
    dispatch = {
      key: 'dispatch',
      label: 'Dispatch',
      state: 'done',
      detail: `${dispatched.length} outbox entr${dispatched.length === 1 ? 'y' : 'ies'} dispatched.`,
      icon: STAGE_ICONS.dispatch!,
    };
  } else if (queued.length > 0) {
    dispatch = {
      key: 'dispatch',
      label: 'Dispatch',
      state: 'active',
      detail: `${queued.length} queued for dispatch${dispatched.length > 0 ? `, ${dispatched.length} already dispatched` : ''}. A retry can wait for its scheduled time.`,
      icon: STAGE_ICONS.dispatch!,
    };
  } else {
    dispatch = {
      key: 'dispatch',
      label: 'Dispatch',
      state: 'skipped',
      detail: `${cancelledOutbox.length} outbox entr${cancelledOutbox.length === 1 ? 'y was' : 'ies were'} cancelled before dispatch.`,
      icon: STAGE_ICONS.dispatch!,
    };
  }

  // 6. RECONCILIATION
  let reconcile: WorkflowStage;
  if (needsRecon) {
    reconcile = {
      key: 'reconcile',
      label: 'Reconciliation',
      state: 'active',
      detail: 'One or more actions need reconciliation before the result can be trusted.',
      icon: STAGE_ICONS.reconcile!,
    };
  } else if (caseInfo.status === 'closed' && detail.classification.closeReason) {
    reconcile = {
      key: 'reconcile',
      label: 'Reconciliation',
      state: 'done',
      detail: `Case closed and classified as: ${closeReasonLabel(detail.classification.closeReason)}.`,
      icon: STAGE_ICONS.reconcile!,
    };
  } else if (dispatched.length > 0) {
    reconcile = {
      key: 'reconcile',
      label: 'Reconciliation',
      state: 'active',
      detail: summary?.nextRetryAt
        ? `Dispatch complete. Next retry is scheduled for ${formatDateTime(summary.nextRetryAt)}. Reconciliation is still pending.`
        : 'Dispatch complete. Waiting for the case to settle and reconcile.',
      icon: STAGE_ICONS.reconcile!,
    };
  } else if (outbox.length > 0) {
    reconcile = {
      key: 'reconcile',
      label: 'Reconciliation',
      state: 'pending',
      detail: 'Not reached: no dispatched action has produced a result yet.',
      icon: STAGE_ICONS.reconcile!,
    };
  } else {
    reconcile = {
      key: 'reconcile',
      label: 'Reconciliation',
      state: 'skipped',
      detail: 'No execution to reconcile yet.',
      icon: STAGE_ICONS.reconcile!,
    };
  }

  const stages = [recommend, policy, approval, commit, dispatch, reconcile];

  let status = 'Monitoring';
  let statusDetail = 'No active exception is stored for this closed case.';
  if (caseInfo.status === 'awaiting_review') {
    status = 'Awaiting Approval';
    statusDetail = 'A human decision is required before the case can continue.';
  } else if (needsRecon) {
    status = 'Reconciling';
    statusDetail = 'A dispatched action needs reconciliation.';
  } else if (caseInfo.status === 'open' && (detail.capabilities.canCommit || queued.length > 0)) {
    status = 'Executing';
    statusDetail = detail.capabilities.canCommit
      ? 'Approved actions are waiting for explicit safe commit.'
      : 'Actions are in the outbox; dispatch or retry timing is in progress.';
  } else if (caseInfo.status === 'open') {
    status = 'Investigating';
    statusDetail =
      latestKernel?.outcome === 'reject'
        ? 'Policy rejected one or more recommendations. Check the evidence and review tasks.'
        : 'The case is open with stored investigation or policy records.';
  } else if (caseInfo.status === 'held') {
    status = 'Investigating';
    statusDetail = researchHold?.reason ?? 'Case is held; the pipeline stopped and recorded the reason.';
  }

  return { stages, status, statusDetail };
}

function IntelligenceCore({ status, active }: { status: string; active: boolean }) {
  const accent =
    status === 'Awaiting Approval'
      ? '#FBBF24'
      : status === 'Executing'
        ? '#60A5FA'
        : status === 'Reconciling'
          ? '#A78BFA'
          : status === 'Investigating'
            ? '#67E8F9'
            : '#34D399';
  const nodes = [
    { cx: 86, cy: 118, r: 3.2, color: '#60A5FA' },
    { cx: 392, cy: 96, r: 3, color: '#A78BFA' },
    { cx: 448, cy: 214, r: 3.6, color: '#67E8F9' },
    { cx: 104, cy: 254, r: 2.8, color: '#60A5FA' },
    { cx: 340, cy: 304, r: 3, color: '#674EFF' },
    { cx: 198, cy: 62, r: 2.6, color: '#67E8F9' },
    { cx: 344, cy: 66, r: 2.4, color: '#60A5FA' },
    { cx: 62, cy: 192, r: 2.4, color: '#A78BFA' },
  ];
  const links = [
    [86, 118, 390, 96],
    [392, 96, 448, 214],
    [448, 214, 340, 304],
    [104, 254, 86, 118],
    [198, 62, 392, 96],
    [344, 66, 448, 214],
    [62, 192, 104, 254],
    [340, 304, 104, 254],
  ] as const;

  return (
    <div className="relative mx-auto flex h-[290px] w-full max-w-[520px] items-center justify-center overflow-hidden sm:h-[330px]">
      <div className="pointer-events-none absolute inset-0 rounded-[2rem] bg-[radial-gradient(circle_at_50%_45%,rgba(96,165,250,0.18),transparent_58%)]" aria-hidden="true" />
      <svg viewBox="0 0 520 360" className="absolute inset-0 h-full w-full" role="img" aria-label="Decorative AI intelligence core visualization">
        <defs>
          <radialGradient id="coreGradient" cx="40%" cy="35%" r="80%">
            <stop offset="0%" stopColor="#BFDBFE" />
            <stop offset="35%" stopColor="#60A5FA" />
            <stop offset="72%" stopColor="#7C5CFC" />
            <stop offset="100%" stopColor="#1E2A5A" />
          </radialGradient>
          <radialGradient id="coreGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#60A5FA" stopOpacity="0.5" />
            <stop offset="55%" stopColor="#7C5CFC" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#0B1020" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="ringGradient" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#60A5FA" stopOpacity="0.85" />
            <stop offset="50%" stopColor="#A78BFA" stopOpacity="0.5" />
            <stop offset="100%" stopColor="#67E8F9" stopOpacity="0.25" />
          </linearGradient>
        </defs>

        <circle cx="260" cy="180" r="148" fill="url(#coreGlow)" />

        <g className="orbit-slow">
          <ellipse cx="260" cy="180" rx="202" ry="76" fill="none" stroke="url(#ringGradient)" strokeWidth="1.2" opacity="0.8" transform="rotate(-17 260 180)" />
          <circle cx="62" cy="140" r="3.2" fill="#67E8F9" className="node-pulse" />
          <circle cx="458" cy="220" r="2.6" fill="#A78BFA" className="node-pulse" />
        </g>
        <g className="orbit-medium">
          <ellipse cx="260" cy="180" rx="158" ry="96" fill="none" stroke="#60A5FA" strokeOpacity="0.35" strokeWidth="1" strokeDasharray="5 9" transform="rotate(22 260 180)" />
          <circle cx="108" cy="234" r="2.8" fill="#60A5FA" className="node-pulse" />
          <circle cx="402" cy="116" r="3" fill="#67E8F9" className="node-pulse" />
        </g>
        <g className="orbit-fast">
          <ellipse cx="260" cy="180" rx="104" ry="38" fill="none" stroke="#67E8F9" strokeOpacity="0.38" strokeWidth="1" transform="rotate(-36 260 180)" />
        </g>

        {links.map(([x1, y1, x2, y2], index) => (
          <line
            key={index}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={index % 2 === 0 ? '#60A5FA' : '#A78BFA'}
            strokeOpacity="0.3"
            strokeWidth="0.8"
            className="neural-path"
          />
        ))}
        {nodes.map((node, index) => (
          <g key={index} className="node-pulse" style={{ animationDelay: `${index * 0.3}s` }}>
            <circle cx={node.cx} cy={node.cy} r={node.r * 2.8} fill={node.color} opacity="0.12" />
            <circle cx={node.cx} cy={node.cy} r={node.r} fill={node.color} />
          </g>
        ))}

        <circle cx="260" cy="180" r="92" fill="none" stroke={accent} strokeOpacity="0.25" strokeWidth="14" className="pulse-ring" />
        <circle cx="260" cy="180" r="74" fill="none" stroke={accent} strokeOpacity="0.5" strokeWidth="1.5" />
        <circle cx="260" cy="180" r="58" fill="url(#coreGradient)" className="core-breathe" />
        <circle cx="260" cy="180" r="58" fill="none" stroke="#E0EEFF" strokeOpacity="0.5" strokeWidth="1.2" />
        <circle cx="242" cy="160" r="13" fill="#F8FAFC" opacity="0.22" />
      </svg>
      <div className="relative z-10 flex flex-col items-center justify-center">
        <BrainCircuit className="h-11 w-11 text-white drop-shadow-[0_2px_10px_rgba(11,16,32,0.5)]" aria-hidden="true" />
        <span className="mt-1.5 text-[10px] font-semibold uppercase tracking-[0.22em] text-white/90">RecoverIQ AI</span>
      </div>
      <div className="absolute bottom-1 left-1/2 z-10 -translate-x-1/2">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#293750] bg-[#0B1020]/80 px-2.5 py-1 text-[10px] text-[#A8B9D5] backdrop-blur">
          <Radio className="h-3 w-3 text-[#67E8F9]" aria-hidden="true" />
          {active ? 'Visual animation · decorative only' : 'Idle visual · case is closed'}
        </span>
      </div>
    </div>
  );
}

function AgentPage() {
  const data = Route.useLoaderData();
  const navigate = useNavigate();
  const detail = data.detail;
  const summary = data.cases.find((item) => item.id === data.selectedCaseId) ?? null;

  if (data.caseNotFound) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="AI Agent Workspace"
          title="Recovery intelligence console"
          description="The dark workspace shows stored investigation state for the selected case."
        />
        <div className="glass-dark rounded-2xl p-5 text-[#F8FAFC]">
          <EmptyState
            icon={BrainCircuit}
            title="Case not found"
            description={`No stored case matches "${data.requestedCaseId ?? ''}". It may not exist or may have been removed by a demo reset.`}
            action={
              <Link to="/agent" className="btn btn-sm bg-[#60A5FA] text-[#08101F] hover:bg-[#7db6fb]">
                Open the latest case
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  if (!detail || !summary) {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="AI Agent Workspace"
          title="Recovery intelligence console"
          description="The dark workspace shows stored investigation state for the selected case."
        />
        <div className="glass-dark rounded-2xl p-5 text-[#F8FAFC]">
          <EmptyState
            icon={BrainCircuit}
            title="No cases to inspect"
            description="Run a demo scenario from the Overview dashboard. The workspace will then show its stored six-stage workflow."
            action={
              <Link to="/" className="btn btn-sm bg-[#60A5FA] text-[#08101F] hover:bg-[#7db6fb]">
                Go to overview
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  const { stages, status, statusDetail } = deriveWorkflow(detail, summary);
  const facts = detail.dossier?.facts ?? [];
  const latestKernel = detail.kernelDecisions[detail.kernelDecisions.length - 1];
  const actions = detail.actions;
  const outbox = detail.actions.map((action) => action.outbox).filter(Boolean);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="AI Agent Workspace"
        title="Recovery intelligence console"
        description="A dark control room over the selected case. Every stage, evidence item, recommendation and activity entry below comes from stored database records. The core animation is decorative."
        actions={
          <>
            <label className="sr-only" htmlFor="agent-case-select">
              Select a case
            </label>
            <select
              id="agent-case-select"
              className="select max-w-[280px] !bg-[#121A2B] !text-[#F8FAFC]"
              value={detail.case.id}
              onChange={(event) => {
                void navigate({ to: '/agent', search: { case: event.target.value } });
              }}
            >
              {data.cases.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.customerName} · {statusLabel(item.status)} · {formatPaise(item.amountPaise)}
                </option>
              ))}
            </select>
            <Link to="/decision" search={{ case: detail.case.id }} className="btn btn-sm border-[#293750] bg-[#1B2740] text-[#F8FAFC] hover:bg-[#243453]">
              <Scale className="h-3.5 w-3.5" aria-hidden="true" />
              Decision Center
            </Link>
          </>
        }
      />

      <div className="glass-dark rounded-2xl p-4 sm:p-5">
        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#A8B9D5]">Six-stage control flow</p>
            <p className="mt-0.5 text-[10.5px] text-[#7F93B3]">
              Derived from stored actions, policy decisions, approval grants, outbox entries and close records.
            </p>
          </div>
          <span className="pill border-[#293750] bg-[#1B2740] text-[#A8B9D5]">AI recommends · Policy decides · Humans approve</span>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          {stages.map((stage, index) => {
            const Icon = stage.icon;
            const stateIcon =
              stage.state === 'done' ? Check : stage.state === 'blocked' ? CircleAlert : stage.state === 'skipped' ? CircleDashed : stage.state === 'active' ? Activity : CircleDashed;
            const StateIcon = stateIcon;
            return (
              <div key={stage.key} className="relative rounded-xl border border-[#293750] bg-[#0D1527]/70 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border ${STAGE_STYLES[stage.state]}`}>
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.05em] ${STAGE_STYLES[stage.state]}`}>
                    <StateIcon className="h-2.5 w-2.5" aria-hidden="true" />
                    {stage.state === 'done' ? 'Done' : stage.state === 'active' ? 'Active' : stage.state === 'blocked' ? 'Blocked' : stage.state === 'skipped' ? 'Skipped' : 'Pending'}
                  </span>
                </div>
                <p className="mt-2.5 text-[10px] font-bold uppercase tracking-[0.11em] text-[#F8FAFC]">
                  <span className="mr-1 text-[#60A5FA]">{String(index + 1).padStart(2, '0')}</span>
                  {stage.label}
                </p>
                <p className="mt-1 text-[10.5px] leading-relaxed text-[#A8B9D5]">{stage.detail}</p>
                <p className="mt-1.5 text-[9.5px] uppercase tracking-[0.08em] text-[#7F93B3]">{STAGE_STATE_LABEL[stage.state]}</p>
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-12">
        <section className="ai-grid-bg relative overflow-hidden rounded-2xl border border-[#293750] bg-[#0E1628] p-4 sm:p-5 xl:col-span-7">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#A8B9D5]">Intelligence core</p>
              <h2 className="mt-1 text-lg font-semibold tracking-tight text-[#F8FAFC]">AI Agent Workspace</h2>
              <p className="mt-1 max-w-md text-xs leading-relaxed text-[#A8B9D5]">
                The core visual reacts to the derived agent status only. It is not a live model process.
              </p>
            </div>
            <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${AGENT_STATUS_COLORS[status] ?? AGENT_STATUS_COLORS.Monitoring}`}>
              <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
              {status}
            </span>
          </div>

          <IntelligenceCore status={status} active={detail.case.status !== 'closed'} />

          <div className="mt-2 rounded-xl border border-[#293750] bg-[#0B1020]/70 p-3.5 sm:flex sm:items-center sm:justify-between sm:gap-4">
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-[0.09em] text-[#7F93B3]">Selected case</p>
              <p className="mt-1 truncate text-sm font-semibold text-[#F8FAFC]">
                {detail.customer.name} <span className="font-normal text-[#7F93B3]">·</span>{' '}
                <span className="font-mono text-xs text-[#A8B9D5]">{detail.case.id}</span>
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-[#A8B9D5]">
                {statusDetail} {detail.invoice.id} · {formatPaise(detail.invoice.amountPaise)} · {detail.invoice.description}
              </p>
            </div>
            <Link to="/cases/$caseId" params={{ caseId: detail.case.id }} className="btn btn-sm mt-3 border-[#293750] bg-[#1B2740] text-[#F8FAFC] hover:bg-[#243453] sm:mt-0">
              Open full case <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </section>

        <section className="glass-dark flex min-h-[420px] flex-col rounded-2xl p-4 sm:p-5 xl:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#A8B9D5]">Live activity stream</p>
              <p className="mt-0.5 text-[10.5px] text-[#7F93B3]">Stored trace records for this case, newest last step first.</p>
            </div>
            <Pill tone="cyan">{detail.traces.length} events</Pill>
          </div>
          <div className="scroll-thin mt-3 max-h-[360px] flex-1 space-y-2 overflow-y-auto pr-1">
            {detail.traces.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[#293750] bg-[#0B1020]/60 px-3 py-5 text-center text-xs text-[#A8B9D5]">
                No trace records are stored for this case.
              </p>
            ) : (
              [...detail.traces].reverse().map((trace) => (
                <div key={trace.id} className="flex gap-2.5 rounded-xl border border-[#293750] bg-[#0D1527]/70 p-3">
                  <span className="mt-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#60A5FA]/10 font-mono text-[10px] text-[#60A5FA]">
                    {trace.seq}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="text-[11.5px] font-semibold text-[#F8FAFC]">{humanize(trace.step)}</p>
                      <span className="pill border-[#293750] bg-[#1B2740] text-[#A8B9D5]">{humanize(trace.actor)}</span>
                      {trace.decision && (
                        <span className="pill border-[#60A5FA]/25 bg-[#60A5FA]/10 text-[#BFDBFE]">{humanize(trace.decision)}</span>
                      )}
                    </div>
                    {trace.reason && <p className="mt-1 text-[10.5px] leading-relaxed text-[#A8B9D5]">{trace.reason}</p>}
                    <p className="mt-1 font-mono text-[9.5px] text-[#7F93B3]">{formatDateTime(trace.createdAt)} · {trace.durationMs} ms</p>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="glass-dark rounded-2xl p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#A8B9D5]">Current investigation</p>
            <FileSearch className="h-4 w-4 text-[#60A5FA]" aria-hidden="true" />
          </div>
          <dl className="mt-3 space-y-2.5 text-xs">
            <div className="flex items-start justify-between gap-3">
              <dt className="text-[#7F93B3]">Customer</dt>
              <dd className="text-right font-medium text-[#F8FAFC]">
                {detail.customer.name}
                <span className="block text-[10.5px] font-normal text-[#A8B9D5]">{detail.customer.email}</span>
              </dd>
            </div>
            <div className="flex items-start justify-between gap-3">
              <dt className="text-[#7F93B3]">Invoice</dt>
              <dd className="text-right font-medium text-[#F8FAFC]">
                {formatPaise(detail.invoice.amountPaise)}
                <span className="block font-mono text-[10px] font-normal text-[#A8B9D5]">{detail.invoice.id}</span>
              </dd>
            </div>
            <div className="flex items-start justify-between gap-3">
              <dt className="text-[#7F93B3]">Case status</dt>
              <dd className="text-right">
                <span className="pill border-[#293750] bg-[#1B2740] text-[#F8FAFC]">{statusLabel(detail.case.status)}</span>
                {detail.case.closeReason && <span className="mt-1 block text-[10.5px] text-[#A8B9D5]">{closeReasonLabel(detail.case.closeReason)}</span>}
              </dd>
            </div>
            <div className="flex items-start justify-between gap-3">
              <dt className="text-[#7F93B3]">Scenario</dt>
              <dd className="text-right text-[11px] text-[#F8FAFC]">{scenarioLabel(detail.case.scenarioKey)}</dd>
            </div>
            <div className="flex items-start justify-between gap-3">
              <dt className="text-[#7F93B3]">Model source</dt>
              <dd className="text-right text-[11px] text-[#F8FAFC]">{detail.case.modelBadgeText}</dd>
            </div>
            <div className="flex items-start justify-between gap-3">
              <dt className="text-[#7F93B3]">Model calls</dt>
              <dd className="text-right font-mono text-[10.5px] text-[#A8B9D5]">
                {detail.case.analysisCalls} analysis · {detail.case.verificationCalls} verification
              </dd>
            </div>
            <div className="flex items-start justify-between gap-3">
              <dt className="text-[#7F93B3]">Latest policy</dt>
              <dd className="text-right text-[11px] text-[#F8FAFC]">
                {latestKernel ? outcomeLabel(latestKernel.outcome) : 'Not evaluated yet'}
              </dd>
            </div>
            <div className="flex items-start justify-between gap-3">
              <dt className="text-[#7F93B3]">Next retry</dt>
              <dd className="text-right text-[10.5px] text-[#A8B9D5]">{summary.nextRetryAt ? formatDateTime(summary.nextRetryAt) : 'None scheduled'}</dd>
            </div>
          </dl>
          <div className="mt-4 flex flex-wrap gap-2 border-t border-[#293750] pt-3">
            <Link to="/decision" search={{ case: detail.case.id }} className="btn btn-sm border-[#293750] bg-[#1B2740] text-[#F8FAFC] hover:bg-[#243453]">
              <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
              Decision
            </Link>
            <Link to="/cases/$caseId" params={{ caseId: detail.case.id }} className="btn btn-sm border-[#293750] bg-[#1B2740] text-[#F8FAFC] hover:bg-[#243453]">
              Case detail
            </Link>
          </div>
        </section>

        <section className="glass-dark rounded-2xl p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#A8B9D5]">Evidence collection</p>
            <Database className="h-4 w-4 text-[#67E8F9]" aria-hidden="true" />
          </div>
          {!detail.dossier ? (
            <div className="mt-3 rounded-xl border border-dashed border-[#293750] bg-[#0B1020]/60 px-3 py-6 text-center">
              <p className="text-xs font-semibold text-[#F8FAFC]">No evidence dossier</p>
              <p className="mt-1 text-[11px] leading-relaxed text-[#A8B9D5]">
                Research did not complete for this case. That happens when the billing read fails or the case is held
                before research. Nothing is invented.
              </p>
            </div>
          ) : (
            <>
              <p className="mt-1.5 text-[10.5px] text-[#7F93B3]">
                Dossier <span className="font-mono text-[#A8B9D5]">{detail.dossier.id}</span> · {facts.length} fact(s) captured
              </p>
              <ul className="scroll-thin mt-3 max-h-[270px] space-y-2 overflow-y-auto pr-1">
                {facts.map((fact) => (
                  <li key={fact.id} className="rounded-xl border border-[#293750] bg-[#0D1527]/70 p-3">
                    <div className="flex items-center gap-2">
                      <span className="pill border-[#67E8F9]/25 bg-[#67E8F9]/10 text-[#67E8F9]">{fact.id}</span>
                      <span className="text-[10px] uppercase tracking-[0.07em] text-[#7F93B3]">{humanize(fact.kind)}</span>
                    </div>
                    <p className="mt-1.5 text-[11px] leading-relaxed text-[#D7E2F5]">{fact.statement}</p>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="glass-dark rounded-2xl p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#A8B9D5]">Agent task board</p>
            <Layers className="h-4 w-4 text-[#A78BFA]" aria-hidden="true" />
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2">
            <div className="rounded-xl border border-[#293750] bg-[#0D1527]/70 p-2.5">
              <p className="text-[10px] text-[#7F93B3]">Proposed</p>
              <p className="mt-1 text-lg font-semibold text-[#F8FAFC]">{actions.length}</p>
            </div>
            <div className="rounded-xl border border-[#293750] bg-[#0D1527]/70 p-2.5">
              <p className="text-[10px] text-[#7F93B3]">Open tasks</p>
              <p className="mt-1 text-lg font-semibold text-[#F8FAFC]">{detail.reviewTasks.filter((task) => task.status === 'open').length}</p>
            </div>
            <div className="rounded-xl border border-[#293750] bg-[#0D1527]/70 p-2.5">
              <p className="text-[10px] text-[#7F93B3]">Outbox</p>
              <p className="mt-1 text-lg font-semibold text-[#F8FAFC]">{outbox.length}</p>
            </div>
          </div>
          <div className="scroll-thin mt-3 max-h-[210px] space-y-2 overflow-y-auto pr-1">
            {actions.length === 0 && detail.reviewTasks.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[#293750] bg-[#0B1020]/60 px-3 py-4 text-center text-[11px] text-[#A8B9D5]">
                No proposed actions or review tasks are stored for this case.
              </p>
            ) : (
              <>
                {actions.map((action) => (
                  <div key={action.id} className="flex items-center justify-between gap-2 rounded-lg border border-[#293750] bg-[#0D1527]/70 px-2.5 py-2">
                    <span className="min-w-0">
                      <span className="block truncate text-[11px] font-medium text-[#F8FAFC]">{actionTypeLabel(action.type)}</span>
                      <span className="block truncate font-mono text-[9.5px] text-[#7F93B3]">{action.id}</span>
                    </span>
                    <span className={`pill shrink-0 border ${action.status === 'approved' || action.status === 'committed' ? 'border-[#34D399]/25 bg-[#34D399]/10 text-[#34D399]' : action.status === 'rejected' ? 'border-[#FB7185]/25 bg-[#FB7185]/10 text-[#FB7185]' : 'border-[#293750] bg-[#1B2740] text-[#A8B9D5]'}`}>
                      {statusLabel(action.status)}
                    </span>
                  </div>
                ))}
                {detail.reviewTasks.map((task) => (
                  <div key={task.id} className="flex items-center justify-between gap-2 rounded-lg border border-[#A78BFA]/20 bg-[#A78BFA]/[0.06] px-2.5 py-2">
                    <span className="min-w-0">
                      <span className="block truncate text-[11px] font-medium text-[#F8FAFC]">{task.title}</span>
                      <span className="block truncate text-[9.5px] text-[#7F93B3]">Review task · {humanize(task.reason)}</span>
                    </span>
                    <span className="pill shrink-0 border border-[#A78BFA]/25 bg-[#A78BFA]/10 text-[#DDD3FF]">{statusLabel(task.status)}</span>
                  </div>
                ))}
              </>
            )}
          </div>
        </section>
      </div>

      <div className="grid gap-4 xl:grid-cols-12">
        <section className="glass-dark rounded-2xl p-4 sm:p-5 xl:col-span-7">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#A8B9D5]">Recovery recommendations</p>
              <p className="mt-1 text-[10.5px] leading-relaxed text-[#7F93B3]">
                Recommendations are advisory. Each one is checked by the deterministic policy kernel and verifier below.
              </p>
            </div>
            <span className="pill border-[#60A5FA]/25 bg-[#60A5FA]/10 text-[#BFDBFE]">Not authorization</span>
          </div>
          {actions.length === 0 ? (
            <p className="mt-3 rounded-xl border border-dashed border-[#293750] bg-[#0B1020]/60 px-3 py-5 text-center text-xs text-[#A8B9D5]">
              No recovery recommendation has been stored for this case.
            </p>
          ) : (
            <div className="mt-3 space-y-2.5">
              {actions.map((action) => (
                <article key={action.id} className="rounded-xl border border-[#293750] bg-[#0D1527]/70 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#60A5FA]/10 text-[#60A5FA]">
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                      <span className="text-xs font-semibold text-[#F8FAFC]">{actionTypeLabel(action.type)}</span>
                      <span className="pill border-[#293750] bg-[#1B2740] text-[#A8B9D5]">Round {action.round}</span>
                      <span className="pill border-[#A78BFA]/25 bg-[#A78BFA]/10 text-[#DDD3FF]">{action.sourceLabel}</span>
                    </div>
                    <span className="pill border-[#293750] bg-[#1B2740] text-[#F8FAFC]">{statusLabel(action.status)}</span>
                  </div>
                  <p className="mt-2 text-[11.5px] text-[#D7E2F5]">
                    <span className="text-[#7F93B3]">Proposed terms: </span>
                    {termsSummary(action.terms)}
                  </p>
                  {action.reason && <p className="mt-1.5 text-[11px] leading-relaxed text-[#A8B9D5]">“{action.reason}”</p>}
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    {action.evidenceIds.map((evidenceId) => (
                      <span key={evidenceId} className="pill border-[#67E8F9]/20 bg-[#67E8F9]/10 text-[#67E8F9]">{evidenceId}</span>
                    ))}
                    {action.verifierVerdict && (
                      <span className="pill border-[#34D399]/25 bg-[#34D399]/10 text-[#34D399]">Verifier: {humanize(action.verifierVerdict)}</span>
                    )}
                    {action.latestDecision && (
                      <span className="pill border-[#FBBF24]/25 bg-[#FBBF24]/10 text-[#FBBF24]">Policy: {outcomeLabel(action.latestDecision.outcome)}</span>
                    )}
                  </div>
                  {action.latestDecision && action.latestDecision.failures.length > 0 && (
                    <ul className="mt-2 space-y-1 rounded-lg border border-[#FB7185]/20 bg-[#FB7185]/[0.06] px-2.5 py-2">
                      {action.latestDecision.failures.map((failure) => (
                        <li key={failure.code} className="text-[10.5px] leading-relaxed text-[#FECDD7]">
                          <span className="font-mono text-[#FB7185]">{failure.code}</span> — {failure.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="glass-dark rounded-2xl p-4 sm:p-5 xl:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#A8B9D5]">Structured agent conversation</p>
              <p className="mt-0.5 text-[10.5px] text-[#7F93B3]">Stored trace messages between system actors. This is not a live chat.</p>
            </div>
            <MessageSquare className="h-4 w-4 text-[#67E8F9]" aria-hidden="true" />
          </div>
          <div className="scroll-thin mt-3 max-h-[390px] space-y-2.5 overflow-y-auto pr-1">
            {detail.traces.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[#293750] bg-[#0B1020]/60 px-3 py-5 text-center text-xs text-[#A8B9D5]">
                No stored messages for this case.
              </p>
            ) : (
              detail.traces.map((trace) => {
                const isHuman = trace.actor === 'human';
                const isModel = trace.actor === 'grok' || trace.actor === 'mock';
                const bubble = isHuman
                  ? 'border-[#A78BFA]/25 bg-[#A78BFA]/10'
                  : isModel
                    ? 'border-[#60A5FA]/25 bg-[#60A5FA]/10'
                    : isModel === false && trace.actor === 'kernel'
                      ? 'border-[#67E8F9]/20 bg-[#67E8F9]/[0.07]'
                      : 'border-[#293750] bg-[#0D1527]/80';
                const ActorIcon = isHuman ? UserCheck : isModel ? Sparkles : trace.actor === 'kernel' ? Scale : trace.actor === 'verifier' ? ShieldCheck : trace.actor === 'dispatcher' ? Send : BadgeCheck;
                return (
                  <div key={trace.id} className={`rounded-xl border p-3 ${bubble}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.07em] text-[#A8B9D5]">
                        <ActorIcon className="h-3 w-3" aria-hidden="true" />
                        {humanize(trace.actor)} · {humanize(trace.step)}
                      </span>
                      <span className="font-mono text-[9px] text-[#7F93B3]">{formatDateTime(trace.createdAt)}</span>
                    </div>
                    {trace.reason ? (
                      <p className="mt-1.5 text-[11.5px] leading-relaxed text-[#E5EDF9]">{trace.reason}</p>
                    ) : (
                      <p className="mt-1.5 text-[11px] italic text-[#7F93B3]">No message text stored for this step.</p>
                    )}
                    {trace.decision && (
                      <span className="mt-1.5 inline-block rounded-full border border-[#293750] bg-[#0B1020]/50 px-2 py-0.5 text-[9.5px] text-[#A8B9D5]">
                        decision: {humanize(trace.decision)}
                      </span>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      <p className="rounded-xl border border-[#293750] bg-[#121A2B]/70 px-4 py-3 text-[10.5px] leading-relaxed text-[#A8B9D5]">
        <span className="font-semibold text-[#F8FAFC]">Honesty note:</span> the glowing core, orbital rings and neural
        nodes are purely visual. The six stages, status label, activity stream, evidence, recommendations and task board
        are derived from the selected case's stored records. No live agent is running when the records are idle.
      </p>

      {detail.case.injectedUnsafe && (
        <ErrorNotice>
          Unsafe injection was enabled for this demo case. The stored policy decisions show what the kernel rejected.
        </ErrorNotice>
      )}
    </div>
  );
}

function AgentPending() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading agent workspace">
      <div className="shimmer h-10 w-72 rounded-xl" />
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }).map((_, index) => (
          <div key={index} className="shimmer h-32 rounded-xl" />
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-12">
        <div className="shimmer h-[420px] rounded-2xl xl:col-span-7" />
        <div className="shimmer h-[420px] rounded-2xl xl:col-span-5" />
      </div>
    </div>
  );
}

function AgentError({ error }: { error: unknown }) {
  return (
    <div className="glass-dark mx-auto max-w-xl rounded-2xl p-6">
      <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-[#FB7185]">Agent workspace unavailable</p>
      <h1 className="mt-2 text-lg font-semibold text-[#F8FAFC]">The workspace could not be loaded</h1>
      <p className="mt-3 break-words rounded-xl border border-[#FB7185]/30 bg-[#FB7185]/10 px-3 py-2 text-xs text-[#FECDD7]">
        {error instanceof Error ? error.message : String(error)}
      </p>
    </div>
  );
}

