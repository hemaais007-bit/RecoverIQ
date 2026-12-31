import type { ReactNode } from 'react';
import {
  HeadContent,
  Link,
  Outlet,
  Scripts,
  createRootRoute,
} from '@tanstack/react-router';
import appCss from '../styles/app.css?url';

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'RecoverIQ — Recovery case console' },
      {
        name: 'description',
        content: 'RecoverIQ operator console for failed subscription payments: AI recommends, deterministic code decides.',
      },
    ],
    links: [{ rel: 'stylesheet', href: appCss }],
  }),
  component: RootComponent,
  notFoundComponent: NotFoundPage,
});

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body className="min-h-screen bg-[#0b0d10] text-zinc-100 antialiased">
        <header className="sticky top-0 z-20 border-b border-zinc-800/80 bg-[#0b0d10]/90 backdrop-blur">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
            <Link to="/" className="group flex min-w-0 items-center gap-2.5">
              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/15 text-sm font-bold text-emerald-300">
                R
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold leading-tight tracking-tight text-zinc-50">
                  RecoverIQ
                </span>
                <span className="hidden truncate text-[11px] leading-tight text-zinc-500 sm:block">
                  Recovery operator console · simulated billing
                </span>
              </span>
            </Link>
            <nav className="flex items-center gap-4 text-xs">
              <Link
                to="/"
                className="text-zinc-400 transition-colors hover:text-zinc-100"
                activeProps={{ className: 'text-zinc-100' }}
              >
                Cases
              </Link>
            </nav>
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
        <footer className="mx-auto max-w-7xl px-4 pb-8 text-[11px] leading-relaxed text-zinc-600 sm:px-6">
          Demo environment: payments, messages, discounts and the clock are simulated. AI recommends;
          deterministic code decides. No real money moves.
        </footer>
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  return (
    <RootDocument>
      <Outlet />
    </RootDocument>
  );
}

function NotFoundPage() {
  return (
    <div className="card mx-auto max-w-lg p-6 text-center">
      <p className="label-caps">404</p>
      <h1 className="mt-2 text-lg font-semibold text-zinc-100">Page not found</h1>
      <p className="mt-1 text-xs leading-relaxed text-zinc-400">
        The page or case you asked for does not exist in this demo database.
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
