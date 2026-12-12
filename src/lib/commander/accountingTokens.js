/**
 * Accounting connection secrets (2026-12-11, round 3 lane 8).
 *
 * Two jobs, one key (env ACCOUNTING_TOKEN_KEY: 32 random bytes, base64):
 *
 *   1. Provider OAuth tokens are stored encrypted at rest with AES-256-GCM.
 *      Each ciphertext is bound (as additional authenticated data) to the
 *      venue, provider and token kind it belongs to, so a ciphertext copied
 *      into another venue's row does not decrypt.
 *   2. The OAuth `state` sent to Intuit / Xero is signed with HMAC-SHA256 over
 *      venue, provider, staff id, a random nonce and a 10 minute expiry. The
 *      callback refuses a state that was altered, expired or names another
 *      provider.
 *
 * The two uses get separate subkeys derived from the one secret with HKDF, so
 * a value produced for one purpose can never be accepted by the other.
 *
 * Nothing here logs or returns a token. Errors carry codes, never values.
 */
import crypto from 'node:crypto';

export const ACCOUNTING_TOKEN_KEY_ENV = 'ACCOUNTING_TOKEN_KEY';
export const STATE_TTL_MS = 10 * 60 * 1000;
const CIPHER_VERSION = 'v1';

export class AccountingSecretError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'AccountingSecretError';
    this.code = code;
  }
}

/** The raw 32-byte key, or null when the env value is missing or malformed. */
export function readTokenKey(env = process.env) {
  const raw = String(env?.[ACCOUNTING_TOKEN_KEY_ENV] || '').trim();
  if (!raw) return null;
  let buf;
  try {
    buf = Buffer.from(raw, 'base64');
  } catch {
    return null;
  }
  return buf.length === 32 ? buf : null;
}

export function isTokenKeyConfigured(env = process.env) {
  return readTokenKey(env) !== null;
}

function requireKey(env) {
  const key = readTokenKey(env);
  if (!key) throw new AccountingSecretError('TOKEN_KEY_MISSING', 'Accounting Token Key Is Not Configured');
  return key;
}

function subkey(env, label) {
  return Buffer.from(crypto.hkdfSync('sha256', requireKey(env), Buffer.alloc(0), `commander-accounting:${label}`, 32));
}

function aadFor({ venueId, provider, kind }) {
  return Buffer.from(`${String(venueId)}|${String(provider)}|${String(kind)}`, 'utf8');
}

/**
 * Encrypt one token. `binding` = { venueId, provider, kind } where kind is
 * 'access' or 'refresh'. Returns `v1.<iv>.<ciphertext>.<tag>` (base64url).
 */
export function encryptToken(plaintext, binding, env = process.env) {
  if (plaintext === undefined || plaintext === null || plaintext === '') return null;
  const key = subkey(env, 'token-encryption');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aadFor(binding));
  const body = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [CIPHER_VERSION, iv.toString('base64url'), body.toString('base64url'), tag.toString('base64url')].join('.');
}

/** Decrypt one token; throws AccountingSecretError('TOKEN_UNREADABLE') on any mismatch. */
export function decryptToken(sealed, binding, env = process.env) {
  if (sealed === undefined || sealed === null || sealed === '') return null;
  const parts = String(sealed).split('.');
  if (parts.length !== 4 || parts[0] !== CIPHER_VERSION) {
    throw new AccountingSecretError('TOKEN_UNREADABLE', 'Stored Token Could Not Be Read');
  }
  const key = subkey(env, 'token-encryption');
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const body = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');
    if (iv.length !== 12 || tag.length !== 16) throw new Error('shape');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aadFor(binding));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    throw new AccountingSecretError('TOKEN_UNREADABLE', 'Stored Token Could Not Be Read');
  }
}

function hmac(env, data) {
  return crypto.createHmac('sha256', subkey(env, 'oauth-state')).update(data).digest('base64url');
}

/**
 * Sign the OAuth state for one connect attempt.
 * @returns {string} `<payload b64url>.<hmac b64url>`
 */
export function signOAuthState({ venueId, provider, staffId, now = Date.now(), nonce } = {}, env = process.env) {
  if (venueId === undefined || venueId === null || venueId === '') throw new AccountingSecretError('STATE_FIELDS', 'Venue Required');
  if (!provider) throw new AccountingSecretError('STATE_FIELDS', 'Provider Required');
  if (!staffId) throw new AccountingSecretError('STATE_FIELDS', 'Staff Required');
  const payload = Buffer.from(JSON.stringify({
    v: String(venueId),
    p: String(provider),
    s: String(staffId),
    n: nonce || crypto.randomBytes(16).toString('base64url'),
    e: now + STATE_TTL_MS,
  }), 'utf8').toString('base64url');
  return `${payload}.${hmac(env, payload)}`;
}

/**
 * Verify a state from the provider callback.
 * @returns {{ ok: true, venueId: string, provider: string, staffId: string, nonce: string, expiresAt: number }
 *         | { ok: false, code: 'STATE_MISSING'|'STATE_TAMPERED'|'STATE_EXPIRED'|'STATE_PROVIDER' }}
 */
export function verifyOAuthState(state, { now = Date.now(), provider = null } = {}, env = process.env) {
  if (!state || typeof state !== 'string' || state.length > 2048) return { ok: false, code: 'STATE_MISSING' };
  const dot = state.indexOf('.');
  if (dot <= 0 || dot !== state.lastIndexOf('.')) return { ok: false, code: 'STATE_TAMPERED' };
  const payload = state.slice(0, dot);
  const given = Buffer.from(state.slice(dot + 1), 'base64url');
  const expected = Buffer.from(hmac(env, payload), 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return { ok: false, code: 'STATE_TAMPERED' };
  }
  let body;
  try {
    body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, code: 'STATE_TAMPERED' };
  }
  if (!body || typeof body !== 'object' || !body.v || !body.p || !body.s || !Number.isFinite(body.e)) {
    return { ok: false, code: 'STATE_TAMPERED' };
  }
  if (body.e <= now) return { ok: false, code: 'STATE_EXPIRED' };
  if (provider && body.p !== provider) return { ok: false, code: 'STATE_PROVIDER' };
  return { ok: true, venueId: body.v, provider: body.p, staffId: body.s, nonce: body.n, expiresAt: body.e };
}

export default {
  ACCOUNTING_TOKEN_KEY_ENV,
  STATE_TTL_MS,
  readTokenKey,
  isTokenKeyConfigured,
  encryptToken,
  decryptToken,
  signOAuthState,
  verifyOAuthState,
};
