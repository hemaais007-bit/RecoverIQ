/**
 * Pure access-gate helpers shared by the server glue and tests.
 * No request APIs and no secrets are stored in this file.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE_NAME = 'recoveriq_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 12;

export interface AccessEnv {
  RECOVERIQ_ACCESS_PASSWORD?: string;
  RECOVERIQ_SESSION_SECRET?: string;
  NODE_ENV?: string;
}

export interface AccessConfig {
  gateEnabled: boolean;
  configured: boolean;
  production: boolean;
  /** HMAC key source: explicit session secret, or the access password when no separate secret is set. */
  sessionKey: string | null;
}

export function getAccessConfig(env: AccessEnv = process.env): AccessConfig {
  const password = env.RECOVERIQ_ACCESS_PASSWORD ?? '';
  const production = env.NODE_ENV === 'production';
  const configured = password.length > 0;
  const gateEnabled = configured || production;
  const explicitSecret = (env.RECOVERIQ_SESSION_SECRET ?? '').trim();
  const sessionKey = gateEnabled ? (explicitSecret || password || null) : null;
  return { gateEnabled, configured, production, sessionKey };
}

function sessionSignature(expiresAtSeconds: number, sessionKey: string): string {
  return createHmac('sha256', sessionKey)
    .update(`recoveriq-session-v1:${expiresAtSeconds}`)
    .digest('base64url');
}

export function createSessionToken(sessionKey: string, nowMs: number = Date.now(), ttlSeconds: number = SESSION_TTL_SECONDS): string {
  const expiresAtSeconds = Math.floor(nowMs / 1000) + ttlSeconds;
  return `${expiresAtSeconds}.${sessionSignature(expiresAtSeconds, sessionKey)}`;
}

export function isSessionTokenValid(
  token: string | undefined | null,
  sessionKey: string,
  nowMs: number = Date.now(),
): boolean {
  if (!token || !sessionKey) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const expiresRaw = parts[0];
  const signature = parts[1];
  if (!expiresRaw || !signature || !/^\d+$/.test(expiresRaw)) return false;
  const expiresAtSeconds = Number(expiresRaw);
  if (!Number.isSafeInteger(expiresAtSeconds) || expiresAtSeconds <= Math.floor(nowMs / 1000)) return false;
  const expected = sessionSignature(expiresAtSeconds, sessionKey);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length) return false;
  return timingSafeEqual(actualBuffer, expectedBuffer);
}

/** Constant-time password comparison that hides length differences. */
export function verifyPassword(candidate: string, expected: string): boolean {
  if (!candidate || !expected) return false;
  const candidateDigest = createHash('sha256').update(candidate).digest();
  const expectedDigest = createHash('sha256').update(expected).digest();
  return timingSafeEqual(candidateDigest, expectedDigest);
}

/**
 * Gate decision for a request.
 * - No password and not production: private local workflow stays open.
 * - Production without a password: fail closed.
 * - Otherwise a valid signed cookie is required.
 */
export function isRequestAuthorized(
  cookieToken: string | undefined | null,
  env: AccessEnv = process.env,
  nowMs: number = Date.now(),
): boolean {
  const config = getAccessConfig(env);
  if (!config.gateEnabled) return true;
  if (!config.configured || !config.sessionKey) return false;
  return isSessionTokenValid(cookieToken, config.sessionKey, nowMs);
}

export function sessionCookieOptions(production: boolean) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: production,
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  };
}
