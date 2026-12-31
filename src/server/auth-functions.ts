import { createServerFn } from '@tanstack/react-start';
import { getAccessStatus, loginWithPassword, logoutSession } from './auth.server.ts';
import { LoginInput } from './contracts.ts';

/** Public: only reports whether the gate is on and whether this browser is signed in. */
export const getAccessStatusFn = createServerFn({ method: 'GET' }).handler(async () => getAccessStatus());

export const loginFn = createServerFn({ method: 'POST' })
  .validator((input: unknown) => LoginInput.parse(input))
  .handler(async ({ data }) => {
    const result = loginWithPassword(data.password);
    if (!result.ok) await new Promise((resolve) => setTimeout(resolve, 300));
    return result;
  });

/** Public: clears the session cookie. */
export const logoutFn = createServerFn({ method: 'POST' }).handler(async () => {
  logoutSession();
  return { ok: true as const };
});
