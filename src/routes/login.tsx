import { useState, type FormEvent } from 'react';
import { createFileRoute, redirect, useNavigate, useRouter } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { LockKeyhole, LogIn, ShieldCheck } from 'lucide-react';
import { getAccessStatusFn, loginFn } from '../server/auth-functions.ts';

export const Route = createFileRoute('/login')({
  loader: async () => {
    const status = await getAccessStatusFn();
    if (status.authenticated) throw redirect({ to: '/' });
    return status;
  },
  component: LoginPage,
});

function LoginPage() {
  const status = Route.useLoaderData();
  const router = useRouter();
  const navigate = useNavigate();
  const loginApi = useServerFn(loginFn);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await loginApi({ data: { password } });
      if (!result.ok) {
        setError(result.error);
        setPassword('');
        return;
      }
      await router.invalidate();
      await navigate({ to: '/' });
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-theme flex min-h-screen items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-5 flex items-center gap-2.5">
          <span className="relative inline-flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#3157D5] to-[#60A5FA] text-base font-bold text-white shadow-[0_8px_20px_-8px_rgba(49,87,213,0.8)]">
            R
          </span>
          <div>
            <p className="text-base font-semibold leading-tight tracking-[-0.02em] text-[var(--text)]">RecoverIQ</p>
            <p className="text-[10px] font-medium uppercase tracking-[0.13em] text-[var(--muted)]">Recovery OS</p>
          </div>
        </div>

        <section className="panel p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--primary-soft)] text-[var(--primary)]">
              <LockKeyhole className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="label-caps">Protected demo workspace</p>
              <h1 className="mt-1 text-lg font-semibold tracking-tight text-[var(--text)]">Sign in to continue</h1>
              <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
                Enter the shared workspace password. It is checked on the server and is not stored in this page.
              </p>
            </div>
          </div>

          {!status.configured ? (
            <p
              role="alert"
              className="mt-4 rounded-xl border border-[color-mix(in_srgb,var(--critical)_30%,transparent)] bg-[var(--critical-soft)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--critical)]"
            >
              The access gate is enabled in production, but <code className="font-mono">RECOVERIQ_ACCESS_PASSWORD</code> is
              not configured on the server. Sensitive actions stay locked until it is set.
            </p>
          ) : (
            <form onSubmit={onSubmit} className="mt-5 space-y-3">
              <div>
                <label htmlFor="access-password" className="text-[11px] font-semibold text-[var(--text)]">
                  Workspace password
                </label>
                <input
                  id="access-password"
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={busy}
                  className="input mt-1.5 w-full"
                  placeholder="Enter shared password"
                />
              </div>
              {error && (
                <p
                  role="alert"
                  className="rounded-xl border border-[color-mix(in_srgb,var(--critical)_30%,transparent)] bg-[var(--critical-soft)] px-3.5 py-2.5 text-xs text-[var(--critical)]"
                >
                  {error}
                </p>
              )}
              <button type="submit" disabled={busy || !password} className="btn btn-primary w-full">
                <LogIn className="h-4 w-4" aria-hidden="true" />
                {busy ? 'Signing in…' : 'Sign in'}
              </button>
            </form>
          )}

          <div className="mt-5 flex items-start gap-2 border-t border-[var(--border)] pt-4 text-[10.5px] leading-relaxed text-[var(--muted)]">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--success)]" aria-hidden="true" />
            <p>
              Payments, messages, discounts and the clock are simulated. AI recommends; deterministic policy code decides;
              humans approve where required.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
