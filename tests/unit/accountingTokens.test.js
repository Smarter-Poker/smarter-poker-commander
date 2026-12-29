/**
 * Round 3 lane 8 (2026-12-11): stored provider tokens are AES-256-GCM
 * ciphertext bound to their venue/provider/kind, and the OAuth state is an
 * HMAC-signed 10 minute ticket. A tampered or expired state is refused.
 */
import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import {
  encryptToken, decryptToken, signOAuthState, verifyOAuthState, isTokenKeyConfigured, STATE_TTL_MS,
} from '../../src/lib/commander/accountingTokens';

const env = { ACCOUNTING_TOKEN_KEY: crypto.randomBytes(32).toString('base64') };
const other = { ACCOUNTING_TOKEN_KEY: crypto.randomBytes(32).toString('base64') };
const bind = { venueId: 12, provider: 'xero', kind: 'refresh' };

describe('token encryption', () => {
  it('round-trips and never stores the plaintext', () => {
    const sealed = encryptToken('refresh-secret-abc', bind, env);
    expect(sealed).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(sealed).not.toContain('refresh-secret-abc');
    expect(decryptToken(sealed, bind, env)).toBe('refresh-secret-abc');
    expect(encryptToken('refresh-secret-abc', bind, env)).not.toBe(sealed);
  });

  it('refuses a ciphertext moved to another venue, provider or kind', () => {
    const sealed = encryptToken('t', bind, env);
    expect(() => decryptToken(sealed, { ...bind, venueId: 13 }, env)).toThrow(/Could Not Be Read/);
    expect(() => decryptToken(sealed, { ...bind, provider: 'quickbooks' }, env)).toThrow();
    expect(() => decryptToken(sealed, { ...bind, kind: 'access' }, env)).toThrow();
  });

  it('refuses a flipped byte and another key', () => {
    const sealed = encryptToken('t', bind, env);
    const parts = sealed.split('.');
    const body = Buffer.from(parts[2], 'base64url');
    body[0] ^= 1;
    parts[2] = body.toString('base64url');
    expect(() => decryptToken(parts.join('.'), bind, env)).toThrow();
    expect(() => decryptToken(sealed, bind, other)).toThrow();
    expect(() => decryptToken('plaintext-token', bind, env)).toThrow();
  });

  it('needs a 32-byte base64 key', () => {
    expect(isTokenKeyConfigured(env)).toBe(true);
    expect(isTokenKeyConfigured({})).toBe(false);
    expect(isTokenKeyConfigured({ ACCOUNTING_TOKEN_KEY: Buffer.alloc(16).toString('base64') })).toBe(false);
    expect(() => encryptToken('t', bind, {})).toThrow(/Not Configured/);
  });
});

describe('signed OAuth state', () => {
  const now = 1_800_000_000_000;
  const fields = { venueId: 12, provider: 'quickbooks', staffId: 'staff-1', now };

  it('verifies within ten minutes and names venue, provider and staff', () => {
    const state = signOAuthState(fields, env);
    const v = verifyOAuthState(state, { now: now + STATE_TTL_MS - 1 }, env);
    expect(v).toEqual(expect.objectContaining({ ok: true, venueId: '12', provider: 'quickbooks', staffId: 'staff-1' }));
    expect(v.nonce).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    expect(signOAuthState(fields, env)).not.toBe(state);
  });

  it('refuses an expired state', () => {
    const state = signOAuthState(fields, env);
    expect(verifyOAuthState(state, { now: now + STATE_TTL_MS }, env)).toEqual({ ok: false, code: 'STATE_EXPIRED' });
  });

  it('refuses a tampered state (another venue written into the payload)', () => {
    const state = signOAuthState(fields, env);
    const [payload, sig] = state.split('.');
    const body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    body.v = '13';
    const forged = `${Buffer.from(JSON.stringify(body)).toString('base64url')}.${sig}`;
    expect(verifyOAuthState(forged, { now }, env)).toEqual({ ok: false, code: 'STATE_TAMPERED' });
    const sigBytes = Buffer.from(sig, 'base64url');
    sigBytes[0] ^= 1;
    expect(verifyOAuthState(`${payload}.${sigBytes.toString('base64url')}`, { now }, env).ok).toBe(false);
    expect(verifyOAuthState(state, { now }, other)).toEqual({ ok: false, code: 'STATE_TAMPERED' });
    expect(verifyOAuthState('', { now }, env)).toEqual({ ok: false, code: 'STATE_MISSING' });
    expect(verifyOAuthState('a.b.c', { now }, env).ok).toBe(false);
  });

  it('refuses a state made for the other provider when one is expected', () => {
    const state = signOAuthState(fields, env);
    expect(verifyOAuthState(state, { now, provider: 'xero' }, env)).toEqual({ ok: false, code: 'STATE_PROVIDER' });
  });

  it('a token ciphertext is not a valid state and the reverse (separate subkeys)', () => {
    const sealed = encryptToken('t', bind, env);
    expect(verifyOAuthState(sealed, { now }, env).ok).toBe(false);
  });
});
