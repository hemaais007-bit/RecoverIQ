import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SESSION_TTL_SECONDS,
  createSessionToken,
  getAccessConfig,
  isRequestAuthorized,
  isSessionTokenValid,
  sessionCookieOptions,
  verifyPassword,
} from '../src/server/auth-core.ts';

describe('shared-password access gate core', () => {
  it('stays open in private local development without a password', () => {
    const env = { NODE_ENV: 'development' };
    assert.equal(getAccessConfig(env).gateEnabled, false);
    assert.equal(isRequestAuthorized(undefined, env), true);
  });

  it('fails closed in production when the password is not configured', () => {
    const env = { NODE_ENV: 'production' };
    const config = getAccessConfig(env);
    assert.equal(config.gateEnabled, true);
    assert.equal(config.configured, false);
    assert.equal(isRequestAuthorized(undefined, env), false);
    assert.equal(isRequestAuthorized(createSessionToken('anything'), env), false);
  });

  it('requires a valid signed session token when a password is configured', () => {
    const env = { NODE_ENV: 'development', RECOVERIQ_ACCESS_PASSWORD: 'correct horse battery staple' };
    const now = 1_800_000_000_000;
    const config = getAccessConfig(env);
    assert.equal(config.gateEnabled, true);
    assert.equal(isRequestAuthorized(undefined, env, now), false);
    assert.equal(isRequestAuthorized('garbage', env, now), false);

    const token = createSessionToken(config.sessionKey as string, now);
    assert.equal(isRequestAuthorized(token, env, now), true);
    assert.equal(isRequestAuthorized(token, env, now + SESSION_TTL_SECONDS * 1000), false);
    assert.equal(isRequestAuthorized(`${token}x`, env, now), false);
    assert.equal(isRequestAuthorized(token, { ...env, RECOVERIQ_ACCESS_PASSWORD: 'another password' }, now), false);
    assert.equal(
      isRequestAuthorized(token, { ...env, RECOVERIQ_SESSION_SECRET: 'separate signing secret' }, now),
      false,
    );
  });

  it('supports a separate session secret and rejects malformed or expired tokens', () => {
    const now = 1_800_000_000_000;
    const env = {
      NODE_ENV: 'production',
      RECOVERIQ_ACCESS_PASSWORD: 'password',
      RECOVERIQ_SESSION_SECRET: 'independent-secret',
    };
    const config = getAccessConfig(env);
    const token = createSessionToken(config.sessionKey as string, now);
    assert.equal(isRequestAuthorized(token, env, now), true);
    assert.equal(isSessionTokenValid('', config.sessionKey as string, now), false);
    assert.equal(isSessionTokenValid('123.invalid', config.sessionKey as string, now), false);
    assert.equal(isSessionTokenValid('not-a-token', config.sessionKey as string, now), false);
    const expired = createSessionToken(config.sessionKey as string, now - SESSION_TTL_SECONDS * 1000 - 1000);
    assert.equal(isSessionTokenValid(expired, config.sessionKey as string, now), false);
  });

  it('compares passwords in constant time and rejects empty values', () => {
    assert.equal(verifyPassword('correct', 'correct'), true);
    assert.equal(verifyPassword('correct', 'wrong'), false);
    assert.equal(verifyPassword('short', 'a much longer password'), false);
    assert.equal(verifyPassword('', ''), false);
    assert.equal(verifyPassword('x', ''), false);
  });

  it('sets secure cookie attributes by environment', () => {
    const prod = sessionCookieOptions(true);
    assert.equal(prod.httpOnly, true);
    assert.equal(prod.sameSite, 'lax');
    assert.equal(prod.secure, true);
    assert.equal(prod.path, '/');
    assert.equal(prod.maxAge, SESSION_TTL_SECONDS);
    const dev = sessionCookieOptions(false);
    assert.equal(dev.secure, false);
    assert.equal(dev.httpOnly, true);
    assert.equal(dev.sameSite, 'lax');
  });
});
