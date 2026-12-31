import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import {
  Activity,
  Bell,
  BrainCircuit,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  CreditCard,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  Moon,
  ReceiptIndianRupee,
  Scale,
  ScrollText,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  UserRound,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { ShellData } from '../server/workspace.ts';
import { DEMO_OPERATOR } from '../domain/demo.ts';
import { logoutFn } from '../server/auth-functions.ts';
import { formatPaise } from '../domain/money.ts';
import { formatDateTime, humanize } from '../lib/format.ts';

const NAV_ITEMS: Array<{ to: string; label: string; icon: LucideIcon; hint: string }> = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, hint: 'Executive recovery dashboard' },
  { to: '/queue', label: 'Recovery Queue', icon: ListChecks, hint: 'Failed payments and cases' },
  { to: '/agent', label: 'AI Agent Workspace', icon: BrainCircuit, hint: 'Live investigation console' },
  { to: '/decision', label: 'Decision Center', icon: Scale, hint: 'Recommendation and policy review' },
  { to: '/approvals', label: 'Approvals', icon: ShieldCheck, hint: 'Human review queue' },
  { to: '/customers', label: 'Customers', icon: Users, hint: 'Customer profiles and history' },
  { to: '/payments', label: 'Payment Attempts', icon: CreditCard, hint: 'Payment history and retries' },
  { to: '/audit', label: 'Audit Trail', icon: ScrollText, hint: 'Persisted events and grants' },
  { to: '/settings', label: 'Settings', icon: Settings, hint: 'Workspace and policy reference' },
];

function isNavActive(pathname: string, to: string): boolean {
  if (to === '/') return pathname === '/';
  if (to === '/queue') return pathname === '/queue' || pathname.startsWith('/cases');
  return pathname === to || pathname.startsWith(`${to}/`);
}

function SidebarContent({
  pathname,
  collapsed,
  onToggleCollapse,
  onNavigate,
  mobile = false,
}: {
  pathname: string;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onNavigate?: () => void;
  mobile?: boolean;
}) {
  const showLabels = mobile || !collapsed;
  return (
    <div className="flex h-full flex-col">
      <div className={`flex h-16 items-center border-b border-[var(--border)] px-4 ${showLabels ? 'justify-between gap-2' : 'justify-center'}`}>
        <Link to="/" onClick={onNavigate} className="flex min-w-0 items-center gap-2.5" aria-label="RecoverIQ home">
          <span className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#3157D5] to-[#60A5FA] text-[15px] font-bold text-white shadow-[0_8px_20px_-8px_rgba(49,87,213,0.8)]">
            R
            <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--surface)] bg-[#67E8F9]" aria-hidden="true" />
          </span>
          {showLabels && (
            <span className="min-w-0">
              <span className="block truncate text-[15px] font-semibold leading-tight tracking-[-0.02em] text-[var(--text)]">
                RecoverIQ
              </span>
              <span className="block truncate text-[10px] font-medium uppercase tracking-[0.13em] text-[var(--muted)]">
                Recovery OS
              </span>
            </span>
          )}
        </Link>
        {showLabels && (
          <button
            type="button"
            onClick={mobile ? onNavigate : onToggleCollapse}
            className="btn btn-ghost btn-sm !px-2"
            aria-label={mobile ? 'Close navigation' : 'Collapse sidebar'}
            title={mobile ? 'Close navigation' : 'Collapse sidebar'}
          >
            {mobile ? <X className="h-4 w-4" aria-hidden="true" /> : <ChevronLeft className="h-4 w-4" aria-hidden="true" />}
          </button>
        )}
      </div>

      {!showLabels && (
        <button
          type="button"
          onClick={onToggleCollapse}
          className="mx-auto mt-2 inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
          aria-label="Expand sidebar"
          title="Expand sidebar"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      )}

      <nav className="scroll-thin mt-3 flex-1 overflow-y-auto px-2.5 pb-3" aria-label="Main navigation">
        {showLabels && <p className="label-caps px-2.5 pb-1.5 pt-1">Workspace</p>}
        <ul className="space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const active = isNavActive(pathname, item.to);
            const Icon = item.icon;
            return (
              <li key={item.to}>
                <Link
                  to={item.to}
                  onClick={onNavigate}
                  title={collapsed && !mobile ? `${item.label} — ${item.hint}` : item.hint}
                  className={`group relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[12.5px] font-medium transition-colors ${
                    showLabels ? '' : 'justify-center'
                  } ${
                    active
                      ? 'bg-[var(--primary-soft)] text-[var(--primary)]'
                      : 'text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]'
                  }`}
                  activeOptions={{ exact: item.to === '/' }}
                >
                  {active && (
                    <span
                      className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-r-full bg-[var(--primary)]"
                      aria-hidden="true"
                    />
                  )}
                  <Icon className="h-[17px] w-[17px] shrink-0" aria-hidden="true" />
                  {showLabels && <span className="truncate">{item.label}</span>}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {showLabels ? (
        <div className="border-t border-[var(--border)] p-3">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-3)] p-3">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--success-soft)] text-[var(--success)]">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-[var(--text)]">Safe recovery mode</p>
                <p className="text-[10px] leading-4 text-[var(--muted)]">Simulated billing · no real money moves</p>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex justify-center border-t border-[var(--border)] py-3">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--success-soft)] text-[var(--success)]" title="Safe recovery mode: simulated billing">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          </span>
        </div>
      )}
    </div>
  );
}

function useClickOutside<T extends HTMLElement>(onOutside: () => void) {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    function handler(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) onOutside();
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onOutside]);
  return ref;
}

function Topbar({ shell, isAiRoute, gateEnabled }: { shell: ShellData; isAiRoute: boolean; gateEnabled: boolean }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const router = useRouter();
  const navigate = useNavigate();
  const logoutApi = useServerFn(logoutFn);
  const [loggingOut, setLoggingOut] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [healthOpen, setHealthOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(isAiRoute ? 'dark' : 'light');

  const searchRef = useClickOutside<HTMLDivElement>(() => setSearchOpen(false));
  const noticeRef = useClickOutside<HTMLDivElement>(() => setNotificationsOpen(false));
  const profileRef = useClickOutside<HTMLDivElement>(() => setProfileOpen(false));
  const healthRef = useClickOutside<HTMLDivElement>(() => setHealthOpen(false));

  useEffect(() => {
    setTheme(isAiRoute ? 'dark' : 'light');
  }, [isAiRoute]);

  useEffect(() => {
    const root = document.documentElement;
    const previousScheme = root.style.colorScheme;
    root.style.colorScheme = theme;
    document.body.style.backgroundColor = theme === 'dark' ? '#0B1020' : '#F8F9FC';
    return () => {
      root.style.colorScheme = previousScheme;
    };
  }, [theme]);

  useEffect(() => {
    setMobileOpen(false);
    setSearchOpen(false);
    setNotificationsOpen(false);
    setProfileOpen(false);
    setHealthOpen(false);
  }, [pathname]);

  // Sync the shell theme with the page wrapper via a data attribute.
  useEffect(() => {
    const wrapper = document.getElementById('app-theme');
    if (wrapper) wrapper.setAttribute('data-theme', theme);
  }, [theme]);

  const results = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return { cases: [], customers: [], invoices: [] };
    return {
      cases: shell.search.cases
        .filter((item) => `${item.id} ${item.customerName} ${item.invoiceId} ${item.status}`.toLowerCase().includes(query))
        .slice(0, 4),
      customers: shell.search.customers
        .filter((item) => `${item.name} ${item.email} ${item.id}`.toLowerCase().includes(query))
        .slice(0, 3),
      invoices: shell.search.invoices
        .filter((item) => `${item.id} ${item.customerName} ${item.description} ${item.status}`.toLowerCase().includes(query))
        .slice(0, 3),
    };
  }, [search, shell.search]);

  const hasResults = results.cases.length + results.customers.length + results.invoices.length > 0;

  function submitSearch() {
    const firstCase = results.cases[0];
    if (firstCase) {
      setSearchOpen(false);
      setSearch('');
      void navigate({ to: '/cases/$caseId', params: { caseId: firstCase.id } });
      return;
    }
    const firstCustomer = results.customers[0];
    if (firstCustomer) {
      setSearchOpen(false);
      setSearch('');
      void navigate({ to: '/customers', search: { customer: firstCustomer.id } });
      return;
    }
    const firstInvoice = results.invoices[0];
    if (firstInvoice) {
      setSearchOpen(false);
      setSearch('');
      void navigate({ to: '/payments', search: { q: firstInvoice.id } });
    }
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logoutApi();
      await router.invalidate();
      await navigate({ to: '/login' });
    } finally {
      setLoggingOut(false);
    }
  }

  const healthy = shell.dbHealthy;
  const modelReady = shell.modelMode !== 'unset';
  const healthLabel = !healthy ? 'Database issue' : !modelReady ? 'Model not configured' : 'Systems operational';
  const healthTone = !healthy ? 'bg-[var(--critical)]' : !modelReady ? 'bg-[var(--warning)]' : 'bg-[var(--success)]';
  const isDarkTheme = theme === 'dark';

  return (
    <>
      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-[60] lg:hidden" role="presentation">
          <div className="absolute inset-0 bg-[#071021]/55 backdrop-blur-sm" onClick={() => setMobileOpen(false)} />
          <aside className="absolute left-0 top-0 h-full w-[270px] max-w-[86vw] border-r border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-float)]">
            <SidebarContent
              pathname={pathname}
              collapsed={false}
              onToggleCollapse={() => setMobileOpen(false)}
              onNavigate={() => setMobileOpen(false)}
              mobile
            />
          </aside>
        </div>
      )}

      <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[color-mix(in_srgb,var(--surface)_88%,transparent)] backdrop-blur-xl">
        <div className="flex min-h-16 flex-wrap items-center gap-2 px-3 py-2.5 sm:px-5 lg:flex-nowrap lg:gap-4 lg:px-7">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="btn btn-secondary btn-sm !px-2.5 lg:hidden"
            aria-label="Open navigation"
          >
            <Menu className="h-4 w-4" aria-hidden="true" />
          </button>

          <div ref={searchRef} className="relative order-3 w-full min-w-0 lg:order-none lg:max-w-xl lg:flex-1">
            <form
              onSubmit={(event) => {
                event.preventDefault();
                submitSearch();
              }}
            >
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--subtle)]" aria-hidden="true" />
              <input
                type="search"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setSearchOpen(true);
                }}
                onFocus={() => setSearchOpen(true)}
                placeholder="Search cases, customers, invoices…"
                aria-label="Global search"
                className="input !h-9 !rounded-xl !bg-[var(--surface-3)] !pl-9 !pr-14"
              />
              <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded-md border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--subtle)] sm:block">
                ⌘K
              </kbd>
            </form>
            {searchOpen && (
              <div className="panel absolute left-0 right-0 top-[calc(100%+8px)] z-50 max-h-[70vh] overflow-y-auto p-2 shadow-[var(--shadow-float)]">
                {!search.trim() ? (
                  <p className="px-2.5 py-3 text-xs text-[var(--muted)]">
                    Search stored cases, customers and invoices. Results come from the current database.
                  </p>
                ) : !hasResults ? (
                  <p className="px-2.5 py-3 text-xs text-[var(--muted)]">No stored records match “{search.trim()}”.</p>
                ) : (
                  <div className="space-y-2">
                    {results.cases.length > 0 && (
                      <div>
                        <p className="label-caps px-2 py-1">Cases</p>
                        {results.cases.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setSearchOpen(false);
                              setSearch('');
                              void navigate({ to: '/cases/$caseId', params: { caseId: item.id } });
                            }}
                            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-[var(--surface-2)]"
                          >
                            <ListChecks className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-medium text-[var(--text)]">{item.customerName}</span>
                              <span className="block truncate font-mono text-[10px] text-[var(--muted)]">
                                {item.id} · {item.invoiceId} · {formatPaise(item.amountPaise)}
                              </span>
                            </span>
                            <span className="pill pill-neutral shrink-0">{humanize(item.status)}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {results.customers.length > 0 && (
                      <div>
                        <p className="label-caps px-2 py-1">Customers</p>
                        {results.customers.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setSearchOpen(false);
                              setSearch('');
                              void navigate({ to: '/customers', search: { customer: item.id } });
                            }}
                            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-[var(--surface-2)]"
                          >
                            <UserRound className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-medium text-[var(--text)]">{item.name}</span>
                              <span className="block truncate text-[10px] text-[var(--muted)]">{item.email}</span>
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                    {results.invoices.length > 0 && (
                      <div>
                        <p className="label-caps px-2 py-1">Invoices</p>
                        {results.invoices.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setSearchOpen(false);
                              setSearch('');
                              void navigate({ to: '/payments', search: { q: item.id } });
                            }}
                            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-[var(--surface-2)]"
                          >
                            <ReceiptIndianRupee className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-medium text-[var(--text)]">{item.customerName}</span>
                              <span className="block truncate text-[10px] text-[var(--muted)]">
                                {item.id} · {item.description} · {formatPaise(item.amountPaise)}
                              </span>
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
            {/* System health */}
            <div ref={healthRef} className="relative hidden sm:block">
              <button
                type="button"
                onClick={() => setHealthOpen((open) => !open)}
                className="btn btn-ghost btn-sm !gap-2 !text-[var(--muted)]"
                aria-expanded={healthOpen}
                aria-label={`System health: ${healthLabel}`}
              >
                <span className={`h-2 w-2 rounded-full ${healthTone} shadow-[0_0_0_3px_color-mix(in_srgb,var(--success)_16%,transparent)]`} aria-hidden="true" />
                <span className="hidden text-[11px] font-medium xl:inline">{healthLabel}</span>
              </button>
              {healthOpen && (
                <div className="panel absolute right-0 top-[calc(100%+8px)] z-50 w-72 p-4 shadow-[var(--shadow-float)]">
                  <p className="text-xs font-semibold text-[var(--text)]">System health</p>
                  <dl className="mt-3 space-y-2 text-[11px]">
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[var(--muted)]">Database</dt>
                      <dd className="inline-flex items-center gap-1.5 font-medium text-[var(--success)]">
                        <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
                        Reachable
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[var(--muted)]">Model mode</dt>
                      <dd className="font-medium text-[var(--text)]">{shell.modelMode}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[var(--muted)]">Database engine</dt>
                      <dd className="font-medium text-[var(--text)]">{shell.usingDevPglite ? 'PGlite (dev memory)' : 'PostgreSQL'}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[var(--muted)]">Simulated clock</dt>
                      <dd className="text-right font-mono text-[10px] text-[var(--text)]">{formatDateTime(shell.simNow)}</dd>
                    </div>
                  </dl>
                  <p className="mt-3 border-t border-[var(--border)] pt-2 text-[10px] leading-relaxed text-[var(--muted)]">
                    Payments, messages, discounts and the clock are simulated. No real money moves.
                  </p>
                </div>
              )}
            </div>

            {/* Theme switcher */}
            <button
              type="button"
              onClick={() => {
                const next = theme === 'dark' ? 'light' : 'dark';
                setTheme(next);
                const wrapper = document.getElementById('app-theme');
                if (wrapper) wrapper.setAttribute('data-theme', next);
              }}
              className="btn btn-ghost btn-sm !px-2.5"
              title={isDarkTheme ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-label={isDarkTheme ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {isDarkTheme ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
            </button>

            {/* Notifications */}
            <div ref={noticeRef} className="relative">
              <button
                type="button"
                onClick={() => setNotificationsOpen((open) => !open)}
                className="btn btn-ghost btn-sm relative !px-2.5"
                aria-label={`Notifications (${shell.notifications.length})`}
                aria-expanded={notificationsOpen}
                title="Notifications"
              >
                <Bell className="h-4 w-4" aria-hidden="true" />
                {shell.notifications.length > 0 && (
                  <span className="absolute right-1 top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--critical)] px-1 text-[9px] font-bold leading-none text-white">
                    {shell.notifications.length}
                  </span>
                )}
              </button>
              {notificationsOpen && (
                <div className="panel absolute right-0 top-[calc(100%+8px)] z-50 w-[min(340px,calc(100vw-24px))] overflow-hidden shadow-[var(--shadow-float)]">
                  <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
                    <div>
                      <p className="text-xs font-semibold text-[var(--text)]">Notifications</p>
                      <p className="mt-0.5 text-[10px] text-[var(--muted)]">Derived from open tasks and outbox records</p>
                    </div>
                    <Link to="/approvals" onClick={() => setNotificationsOpen(false)} className="text-[11px] font-semibold text-[var(--primary)] hover:underline">
                      Approvals
                    </Link>
                  </div>
                  {shell.notifications.length === 0 ? (
                    <p className="px-4 py-5 text-center text-xs text-[var(--muted)]">No open notifications. All stored tasks are resolved.</p>
                  ) : (
                    <ul className="max-h-80 divide-y divide-[var(--border)] overflow-y-auto">
                      {shell.notifications.map((item) => (
                        <li key={item.id}>
                          <Link
                            to={item.href}
                            onClick={() => setNotificationsOpen(false)}
                            className="flex gap-2.5 px-4 py-3 transition-colors hover:bg-[var(--surface-2)]"
                          >
                            <span
                              className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                                item.tone === 'bad' ? 'bg-[var(--critical)]' : 'bg-[var(--warning)]'
                              }`}
                              aria-hidden="true"
                            />
                            <span className="min-w-0">
                              <span className="block text-xs font-semibold text-[var(--text)]">{item.title}</span>
                              <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--muted)]">{item.detail}</span>
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {/* Profile / workspace menu */}
            <div ref={profileRef} className="relative">
              <button
                type="button"
                onClick={() => setProfileOpen((open) => !open)}
                className="flex items-center gap-2 rounded-xl border border-transparent px-1.5 py-1 transition-colors hover:border-[var(--border)] hover:bg-[var(--surface-2)]"
                aria-label="Workspace and profile menu"
                aria-expanded={profileOpen}
              >
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-[#3157D5] to-[#7c5cfc] text-[11px] font-bold text-white">
                  OP
                </span>
                <span className="hidden text-left md:block">
                  <span className="block text-[11px] font-semibold leading-tight text-[var(--text)]">Ops Operator</span>
                  <span className="block text-[10px] leading-tight text-[var(--muted)]">Demo workspace</span>
                </span>
                <ChevronDown className="hidden h-3.5 w-3.5 text-[var(--muted)] sm:block" aria-hidden="true" />
              </button>
              {profileOpen && (
                <div className="panel absolute right-0 top-[calc(100%+8px)] z-50 w-64 p-2 shadow-[var(--shadow-float)]">
                  <div className="px-2.5 py-2">
                    <p className="text-xs font-semibold text-[var(--text)]">Ops Operator</p>
                    <p className="mt-0.5 text-[11px] text-[var(--muted)]">{DEMO_OPERATOR}</p>
                    <p className="mt-1.5 text-[10px] leading-relaxed text-[var(--muted)]">
                      Fixed demo operator. No individual accounts or role switching in this single-tenant build.
                    </p>
                  </div>
                  <div className="my-1 border-t border-[var(--border)]" />
                  <Link to="/settings" onClick={() => setProfileOpen(false)} className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-[var(--text)] transition-colors hover:bg-[var(--surface-2)]">
                    <Settings className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                    Workspace settings
                  </Link>
                  <Link to="/audit" onClick={() => setProfileOpen(false)} className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-[var(--text)] transition-colors hover:bg-[var(--surface-2)]">
                    <Activity className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                    Audit trail
                  </Link>
                  <div className="mt-1 flex items-center gap-2 rounded-lg bg-[var(--surface-3)] px-2.5 py-2 text-[10px] leading-relaxed text-[var(--muted)]">
                    <CircleDollarSign className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    Simulated billing only. No live transactions.
                  </div>
                  {gateEnabled && (
                    <button
                      type="button"
                      onClick={() => void handleLogout()}
                      disabled={loggingOut}
                      className="mt-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-2)] disabled:opacity-60"
                    >
                      <LogOut className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                      {loggingOut ? 'Signing out…' : 'Sign out of workspace'}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </header>
    </>
  );
}

export function AppShell({ shell, children, gateEnabled = false }: { shell: ShellData; children: ReactNode; gateEnabled?: boolean }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const isAiRoute = pathname.startsWith('/agent');
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem('recoveriq.sidebar.collapsed') === '1');
    } catch {
      // Ignore storage access failures.
    }
  }, []);

  function toggleCollapse() {
    setCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem('recoveriq.sidebar.collapsed', next ? '1' : '0');
      } catch {
        // Ignore storage access failures.
      }
      return next;
    });
  }

  return (
    <div id="app-theme" data-theme={isAiRoute ? 'dark' : 'light'} className="app-theme">
      <div className="flex min-h-screen">
        <aside
          className={`sticky top-0 hidden h-screen shrink-0 border-r border-[var(--border)] bg-[var(--surface)] transition-[width] duration-200 lg:block ${
            collapsed ? 'w-[76px]' : 'w-[248px]'
          }`}
        >
          <SidebarContent
            pathname={pathname}
            collapsed={collapsed}
            onToggleCollapse={toggleCollapse}
          />
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <Topbar shell={shell} isAiRoute={isAiRoute} gateEnabled={gateEnabled} />
          <main className="mx-auto w-full max-w-[1560px] flex-1 px-3 py-4 sm:px-5 sm:py-6 lg:px-7 lg:py-7">
            {children}
          </main>
          <footer className="mx-auto w-full max-w-[1560px] px-4 pb-6 text-[10px] leading-relaxed text-[var(--muted)] sm:px-5 lg:px-7">
            RecoverIQ demo environment: payments, messages, discounts and the clock are simulated. AI recommends;
            deterministic policy code decides; humans approve where required. No real money moves.
          </footer>
        </div>
      </div>
    </div>
  );
}
