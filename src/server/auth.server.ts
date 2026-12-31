import { deleteCookie, getCookie, setCookie } from '@tanstack/react-start/server';
import {
  SESSION_COOKIE_NAME,
  createSessionToken,
  getAccessConfig,
  isRequestAuthorized,
  sessionCookieOptions,
  verifyPassword,
  type AccessEnv,
} from './auth-core.ts';

export class AccessDeniedError extends Error {
  constructor(message = 'Access denied. Sign in with the shared workspace password.') {
    super(message);
    this.name = 'AccessDeniedError';
  }
}

export interface AccessStatus {
  gateEnabled: boolean;
  configured: boolean;
  authenticated: boolean;
}

export function getAccessStatus(env: AccessEnv = process.env): AccessStatus {
  const config = getAccessConfig(env);
  if (!config.gateEnabled) return { gateEnabled: false, configured: true, authenticated: true };
  const token = getCookie(SESSION_COOKIE_NAME);
  return {
    gateEnabled: true,
    configured: config.configured,
    authenticated: isRequestAuthorized(token, env),
  };
}

/** Call at the start of every sensitive server function. */
export async function assertAccess(env: AccessEnv = process.env): Promise<void> {
  const config = getAccessConfig(env);
  if (!config.gateEnabled) return;
  if (!config.configured || !config.sessionKey) {
    throw new AccessDeniedError('Access gate is not configured. Set RECOVERIQ_ACCESS_PASSWORD on the server.');
  }
  const token = getCookie(SESSION_COOKIE_NAME);
  if (!isRequestAuthorized(token, env)) throw new AccessDeniedError();
}

export function loginWithPassword(password: string, env: AccessEnv = process.env): { ok: true } | { ok: false; error: string } {
  const config = getAccessConfig(env);
  if (!config.configured || !config.sessionKey) {
    return { ok: false, error: 'Access gate is not configured on this server.' };
  }
  if (!verifyPassword(password, env.RECOVERIQ_ACCESS_PASSWORD ?? '')) {
    return { ok: false, error: 'Incorrect password.' };
  }
  const token = createSessionToken(config.sessionKey);
  setCookie(SESSION_COOKIE_NAME, token, sessionCookieOptions(config.production));
  return { ok: true };
}

export function logoutSession(): void {
  deleteCookie(SESSION_COOKIE_NAME, { path: '/' });
}
