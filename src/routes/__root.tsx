import type { ReactNode } from 'react';
import {
  HeadContent,
  Link,
  Outlet,
  Scripts,
  createRootRoute,
  redirect,
} from '@tanstack/react-router';
import appCss from '../styles/app.css?url';
import { AppShell } from '../components/AppShell.tsx';
import { getShellDataFn } from '../server/workspace-functions.ts';
import { getAccessStatusFn } from '../server/auth-functions.ts';

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'RecoverIQ — Revenue recovery OS' },
      {
        name: 'description',
        content:
          'RecoverIQ revenue recovery workspace: AI recommends, deterministic policy decides, humans approve where required, and execution is verified.',
      },
    ],
    links: [{ rel: 'stylesheet', href: appCss }],
  }),
  beforeLoad: async ({ location }) => {
    const access = await getAccessStatusFn();
    if (access.gateEnabled && !access.authenticated && location.pathname !== '/login') {
      throw redirect({ to: '/login' });
    }
    return { access };
  },
  loader: async ({ context }) => {
    const shell = context.access.authenticated ? await getShellDataFn() : null;
    return { access: context.access, shell };
  },
  pendingComponent: RootPending,
  errorComponent: RootError,
  component: RootComponent,
  notFoundComponent: NotFoundPage,
});

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body className="min-h-screen antialiased">
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { access, shell } = Route.useLoaderData();
  if (!access.authenticated || !shell) {
    return (
      <RootDocument>
        <Outlet />
      </RootDocument>
    );
  }
  return (
    <RootDocument>
      <AppShell shell={shell} gateEnabled={access.gateEnabled}>
        <Outlet />
      </AppShell>
    </RootDocument>
  );
}

function RootPending() {
  return (
    <RootDocument>
      <div className="app-theme flex min-h-screen items-center justify-center p-6">
        <div className="text-center">
          <div className="mx-auto mb-3 h-10 w-10 rounded-xl bg-gradient-to-br from-[#3157D5] to-[#60A5FA] shadow-[0_10px_25px_-10px_rgba(49,87,213,0.8)]" />
          <p className="text-sm font-semibold">Loading RecoverIQ…</p>
          <p className="mt-1 text-xs text-[var(--muted)]">Reading the current workspace data.</p>
        </div>
      </div>
    </RootDocument>
  );
}

function RootError({ error }: { error: unknown }) {
  return (
    <RootDocument>
      <div className="app-theme flex min-h-screen items-center justify-center p-5">
        <div className="panel w-full max-w-lg p-6">
          <p className="label-caps text-[var(--critical)]">Workspace unavailable</p>
          <h1 className="mt-2 text-lg font-semibold">RecoverIQ could not load workspace data</h1>
          <p className="mt-2 break-words rounded-lg border border-[color-mix(in_srgb,var(--critical)_30%,transparent)] bg-[var(--critical-soft)] px-3 py-2 text-xs leading-relaxed text-[var(--critical)]">
            {error instanceof Error ? error.message : String(error)}
          </p>
          <p className="mt-3 text-xs leading-relaxed text-[var(--muted)]">
            Check that <code className="font-mono">DATABASE_URL</code> is set and the schema is migrated and seeded. For
            a local in-memory demo, start with <code className="font-mono">RECOVERIQ_DEV_PGLITE=1</code>.
          </p>
        </div>
      </div>
    </RootDocument>
  );
}

function NotFoundPage() {
  return (
    <div className="panel mx-auto max-w-lg p-6 text-center">
      <p className="label-caps">404</p>
      <h1 className="mt-2 text-lg font-semibold text-[var(--text)]">Page not found</h1>
      <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
        The page or case you asked for does not exist in this demo database.
      </p>
      <Link to="/" className="btn btn-primary mt-4">
        Back to overview
      </Link>
    </div>
  );
}
