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
export const ACCOUNTING_TOKEN_KEY_PREVIOUS_ENV = 'ACCOUNTING_TOKEN_KEY_PREVIOUS';
export const STATE_TTL_MS = 10 * 60 * 1000;
const CIPHER_VERSION = 'v1';

export class AccountingSecretError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'AccountingSecretError';
    this.code = code;
  }
}

function parseBase64Key32(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return null;
  let buf;
  try {
    buf = Buffer.from(clean, 'base64');
  } catch {
    return null;
  }
  return buf.length === 32 ? buf : null;
}

/** The raw 32-byte primary key, or null when the env value is missing or malformed. */
export function readTokenKey(env = process.env) {
  return parseBase64Key32(env?.[ACCOUNTING_TOKEN_KEY_ENV]);
}

/** Ordered key ring: [ACCOUNTING_TOKEN_KEY, ACCOUNTING_TOKEN_KEY_PREVIOUS] (valid 32-byte keys only). */
export function readTokenKeyRing(env = process.env) {
  const primary = parseBase64Key32(env?.[ACCOUNTING_TOKEN_KEY_ENV]);
  const previous = parseBase64Key32(env?.[ACCOUNTING_TOKEN_KEY_PREVIOUS_ENV]);
  const ring = [];
  if (primary) ring.push(primary);
  if (previous && (!primary || !previous.equals(primary))) ring.push(previous);
  return ring;
}

export function isTokenKeyConfigured(env = process.env) {
  return readTokenKey(env) !== null;
}

function requireKey(env) {
  const key = readTokenKey(env);
  if (!key) throw new AccountingSecretError('TOKEN_KEY_MISSING', 'Accounting Token Key Is Not Configured');
  return key;
}

function subkeyFromRaw(rawKey, label) {
  return Buffer.from(crypto.hkdfSync('sha256', rawKey, Buffer.alloc(0), `commander-accounting:${label}`, 32));
}

function subkey(env, label) {
  return subkeyFromRaw(requireKey(env), label);
}

function aadFor({ venueId, provider, kind }) {
  return Buffer.from(`${String(venueId)}|${String(provider)}|${String(kind)}`, 'utf8');
}

/**
 * Encrypt one token. `binding` = { venueId, provider, kind } where kind is
 * 'access' or 'refresh'.
 * Supports both `v1.<iv>.<ciphertext>.<tag>` (default) and `v1:<iv>.<ciphertext>.<tag>`
 * when `options.colonPrefix === true` (A3 version-tagged format).
 */
export function encryptToken(plaintext, binding, env = process.env, options = {}) {
  if (plaintext === undefined || plaintext === null || plaintext === '') return null;
  const key = subkey(env, 'token-encryption');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aadFor(binding));
  const body = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = [iv.toString('base64url'), body.toString('base64url'), tag.toString('base64url')].join('.');
  return options?.colonPrefix === true
    ? `${CIPHER_VERSION}:${payload}`
    : `${CIPHER_VERSION}.${payload}`;
}

export function encryptVersionedToken(plaintext, binding, env = process.env) {
  return encryptToken(plaintext, binding, env, { colonPrefix: true });
}

function parseSealedTokenParts(sealed) {
  const raw = String(sealed);
  // 1. Version-tagged `v1:<iv>.<body>.<tag>` or `v1:<iv>:<body>:<tag>`
  if (raw.startsWith(`${CIPHER_VERSION}:`)) {
    const rest = raw.slice(CIPHER_VERSION.length + 1);
    const parts = rest.includes('.') ? rest.split('.') : rest.split(':');
    return parts.length === 3 ? parts : null;
  }
  // 2. Version-tagged `v1.<iv>.<body>.<tag>`
  if (raw.startsWith(`${CIPHER_VERSION}.`)) {
    const parts = raw.split('.');
    return parts.length === 4 ? parts.slice(1) : null;
  }
  // 3. Backward-compatible unprefixed legacy `<iv>.<body>.<tag>` or `<iv>:<body>:<tag>`
  const legacyParts = raw.includes('.') ? raw.split('.') : (raw.includes(':') ? raw.split(':') : []);
  if (legacyParts.length === 3 && legacyParts.every((p) => /^[A-Za-z0-9_-]+$/.test(p))) {
    return legacyParts;
  }
  return null;
}

/**
 * Decrypt one token using the active key ring (`ACCOUNTING_TOKEN_KEY` first,
 * falling back to `ACCOUNTING_TOKEN_KEY_PREVIOUS`); throws
 * AccountingSecretError('TOKEN_UNREADABLE') on any mismatch.
 */
export function decryptToken(sealed, binding, env = process.env) {
  if (sealed === undefined || sealed === null || sealed === '') return null;
  const ring = readTokenKeyRing(env);
  if (ring.length === 0) {
    throw new AccountingSecretError('TOKEN_KEY_MISSING', 'Accounting Token Key Is Not Configured');
  }
  const parts = parseSealedTokenParts(sealed);
  if (!parts) {
    throw new AccountingSecretError('TOKEN_UNREADABLE', 'Stored Token Could Not Be Read');
  }
  let iv;
  let body;
  let tag;
  try {
    iv = Buffer.from(parts[0], 'base64url');
    body = Buffer.from(parts[1], 'base64url');
    tag = Buffer.from(parts[2], 'base64url');
    if (iv.length !== 12 || tag.length !== 16) throw new Error('shape');
  } catch {
    throw new AccountingSecretError('TOKEN_UNREADABLE', 'Stored Token Could Not Be Read');
  }

  const aad = aadFor(binding);
  for (const rawKey of ring) {
    try {
      const key = subkeyFromRaw(rawKey, 'token-encryption');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    } catch {
      // Try next key in rotation ring
    }
  }
  throw new AccountingSecretError('TOKEN_UNREADABLE', 'Stored Token Could Not Be Read');
}

function hmac(env, data) {
  return crypto.createHmac('sha256', subkey(env, 'oauth-state')).update(data).digest('base64url');
}

/**
 * Sign the OAuth state for one connect attempt.
 * @returns {string} `<payload b64url>.<hmac b64url>`
 */
export function signOAuthState({ venueId, provider, staffId, now = Date.now(), nonce, cookieBound = false } = {}, env = process.env) {
  if (venueId === undefined || venueId === null || venueId === '') throw new AccountingSecretError('STATE_FIELDS', 'Venue Required');
  if (!provider) throw new AccountingSecretError('STATE_FIELDS', 'Provider Required');
  if (!staffId) throw new AccountingSecretError('STATE_FIELDS', 'Staff Required');
  const payload = Buffer.from(JSON.stringify({
    v: String(venueId),
    p: String(provider),
    s: String(staffId),
    n: nonce || crypto.randomBytes(16).toString('base64url'),
    e: now + STATE_TTL_MS,
    ...(cookieBound ? { cb: 1 } : {}),
  }), 'utf8').toString('base64url');
  return `${payload}.${hmac(env, payload)}`;
}

/**
 * Verify a state from the provider callback.
 * @returns {{ ok: true, venueId: string, provider: string, staffId: string, nonce: string, expiresAt: number, cookieBound: boolean }
 *         | { ok: false, code: 'STATE_MISSING'|'STATE_TAMPERED'|'STATE_EXPIRED'|'STATE_PROVIDER' }}
 */
export function verifyOAuthState(state, { now = Date.now(), provider = null } = {}, env = process.env) {
  if (!state || typeof state !== 'string' || state.length > 2048) return { ok: false, code: 'STATE_MISSING' };
  const dot = state.indexOf('.');
  if (dot <= 0 || dot !== state.lastIndexOf('.')) return { ok: false, code: 'STATE_TAMPERED' };
  const payload = state.slice(0, dot);
  const given = Buffer.from(state.slice(dot + 1), 'base64url');
  const ring = readTokenKeyRing(env);
  if (ring.length === 0) return { ok: false, code: 'STATE_TAMPERED' };
  let sigMatched = false;
  for (const rawKey of ring) {
    const expected = Buffer.from(
      crypto.createHmac('sha256', subkeyFromRaw(rawKey, 'oauth-state')).update(payload).digest('base64url'),
      'base64url'
    );
    if (given.length === expected.length && crypto.timingSafeEqual(given, expected)) {
      sigMatched = true;
      break;
    }
  }
  if (!sigMatched) {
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
  return {
    ok: true,
    venueId: body.v,
    provider: body.p,
    staffId: body.s,
    nonce: body.n,
    expiresAt: body.e,
    cookieBound: body.cb === 1,
  };
}

export default {
  ACCOUNTING_TOKEN_KEY_ENV,
  ACCOUNTING_TOKEN_KEY_PREVIOUS_ENV,
  STATE_TTL_MS,
  readTokenKey,
  readTokenKeyRing,
  isTokenKeyConfigured,
  encryptToken,
  encryptVersionedToken,
  decryptToken,
  signOAuthState,
  verifyOAuthState,
};
