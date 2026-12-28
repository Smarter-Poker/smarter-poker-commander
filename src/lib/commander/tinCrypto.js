// @ts-check
/**
 * Envelope / HKDF AES-256-GCM Encryption & Blind-Index HMAC for Taxpayer IDs (P2-25).
 *
 * Security Invariants:
 *   - Uses `ACCOUNTING_TOKEN_KEY` (with `ACCOUNTING_TOKEN_KEY_PREVIOUS` decryption rotation ring).
 *   - FAILS CLOSED (`TinCryptoError('TIN_KEY_MISSING')`) when `ACCOUNTING_TOKEN_KEY` is absent or < 32 bytes.
 *   - Derives separate HKDF-SHA256 subkeys for AES-256-GCM (`commander-tin-aes-v1`) and
 *     HMAC-SHA256 (`commander-tin-hmac-v1`).
 *   - Binds ciphertext AAD to `venueId` so a ciphertext copied across venues refuses to decrypt.
 *   - Emits `v1:<ivB64Url>.<cipherB64Url>.<tagB64Url>` matching PostgreSQL constraint
 *     `CHECK (tin_ciphertext_v1 IS NULL OR tin_ciphertext_v1 LIKE 'v1:%')`.
 *   - NEVER logs, echoes, or includes raw 9-digit SSN/EIN in errors or GET responses.
 */
import crypto from 'node:crypto';

export const TIN_KEY_ENV = 'ACCOUNTING_TOKEN_KEY';
export const TIN_KEY_PREVIOUS_ENV = 'ACCOUNTING_TOKEN_KEY_PREVIOUS';

export class TinCryptoError extends Error {
  /**
   * @param {string} code
   * @param {string} [message]
   */
  constructor(code, message) {
    super(message || code);
    this.name = 'TinCryptoError';
    this.code = code;
  }
}

/** @param {unknown} rawValue */
function parseKeyMaterial32(rawValue) {
  const clean = String(rawValue ?? '').trim();
  if (!clean) return null;

  // 1. Standard 32-byte base64 key (44 chars, same format as accountingTokens.js)
  try {
    const b64 = Buffer.from(clean, 'base64');
    if (b64.length === 32) return b64;
  } catch { /* try next */ }

  // 2. 64-character hex key (32 bytes)
  if (/^[0-9a-f]{64}$/i.test(clean)) {
    return Buffer.from(clean, 'hex');
  }

  // 3. High-entropy raw 32+ byte secret string
  if (Buffer.byteLength(clean, 'utf8') >= 32) {
    return crypto.createHash('sha256').update(clean, 'utf8').digest();
  }

  return null;
}

/** @param {Record<string, string | undefined>} [env] */
function requirePrimaryTinKey(env = process.env) {
  const key = parseKeyMaterial32(env?.[TIN_KEY_ENV]);
  if (!key) {
    throw new TinCryptoError(
      'TIN_KEY_MISSING',
      'ACCOUNTING_TOKEN_KEY Must Be Configured With 32 Bytes Of Key Material For TIN Encryption',
    );
  }
  return key;
}

/** @param {Record<string, string | undefined>} [env] */
function readTinKeyRing(env = process.env) {
  const primary = parseKeyMaterial32(env?.[TIN_KEY_ENV]);
  const previous = parseKeyMaterial32(env?.[TIN_KEY_PREVIOUS_ENV]);
  const ring = [];
  if (primary) ring.push(primary);
  if (previous && (!primary || !previous.equals(primary))) ring.push(previous);
  if (ring.length === 0) {
    throw new TinCryptoError(
      'TIN_KEY_MISSING',
      'ACCOUNTING_TOKEN_KEY Must Be Configured With 32 Bytes Of Key Material For TIN Decryption',
    );
  }
  return ring;
}

/**
 * @param {Buffer} masterKey
 * @param {string} purpose
 */
function deriveTinSubkey(masterKey, purpose) {
  return Buffer.from(
    crypto.hkdfSync('sha256', masterKey, Buffer.alloc(0), `commander-tax:${purpose}`, 32),
  );
}

/**
 * Validate and normalize a 9-digit US SSN, ITIN, or EIN to 9 bare digits.
 * Rejects malformed or all-zero placeholders without echoing input in error text.
 * @param {unknown} rawTin
 */
export function normalizeTinDigits(rawTin) {
  const digits = String(rawTin ?? '').replace(/[\s-]/g, '');
  if (!/^\d{9}$/.test(digits) || digits === '000000000') {
    throw new TinCryptoError('INVALID_TIN_FORMAT', 'Taxpayer Identification Number Must Be A Valid 9-Digit SSN, ITIN, Or EIN');
  }
  return digits;
}

/**
 * Extract only the last 4 digits of a validated 9-digit TIN.
 * @param {unknown} rawTin
 */
export function extractTinLast4(rawTin) {
  const digits = normalizeTinDigits(rawTin);
  return digits.slice(-4);
}

/**
 * Compute deterministic blind-index HMAC-SHA256 hex digest of a 9-digit TIN.
 * @param {unknown} rawTin
 * @param {{ venueId?: string | number | null }} [opts]
 * @param {Record<string, string | undefined>} [env]
 */
export function computeTinHmacSha256(rawTin, { venueId = '' } = {}, env = process.env) {
  const digits = normalizeTinDigits(rawTin);
  const subkey = deriveTinSubkey(requirePrimaryTinKey(env), 'tin-hmac-v1');
  const scope = venueId !== null && venueId !== undefined && String(venueId).trim() !== ''
    ? `${String(venueId).trim()}|${digits}`
    : digits;
  return crypto.createHmac('sha256', subkey).update(scope, 'utf8').digest('hex');
}

/** @param {{ venueId?: string | number | null }} [opts] */
function buildTinAad({ venueId = '' } = {}) {
  return Buffer.from(`commander-w2g-tin|venue:${String(venueId ?? '').trim()}`, 'utf8');
}

/**
 * Encrypt a 9-digit TIN with AES-256-GCM (`v1:<iv>.<ciphertext>.<tag>`).
 * @param {unknown} rawTin
 * @param {{ venueId?: string | number | null }} [opts]
 * @param {Record<string, string | undefined>} [env]
 */
export function encryptTinV1(rawTin, { venueId = '' } = {}, env = process.env) {
  const digits = normalizeTinDigits(rawTin);
  const key = deriveTinSubkey(requirePrimaryTinKey(env), 'tin-aes-gcm-v1');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(buildTinAad({ venueId }));
  const encrypted = Buffer.concat([cipher.update(digits, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}.${encrypted.toString('base64url')}.${tag.toString('base64url')}`;
}

/**
 * Decrypt a `v1:<iv>.<ciphertext>.<tag>` TIN ciphertext back to 9 digits.
 * @param {unknown} ciphertext
 * @param {{ venueId?: string | number | null }} [opts]
 * @param {Record<string, string | undefined>} [env]
 */
export function decryptTinV1(ciphertext, { venueId = '' } = {}, env = process.env) {
  const ring = readTinKeyRing(env);
  if (typeof ciphertext !== 'string' || !ciphertext.startsWith('v1:')) {
    throw new TinCryptoError('TIN_CIPHERTEXT_INVALID', 'Stored Encrypted TIN Format Is Invalid');
  }
  const parts = ciphertext.slice(3).split('.');
  if (parts.length !== 3) {
    throw new TinCryptoError('TIN_CIPHERTEXT_INVALID', 'Stored Encrypted TIN Envelope Is Malformed');
  }
  let iv;
  let body;
  let tag;
  try {
    iv = Buffer.from(parts[0], 'base64url');
    body = Buffer.from(parts[1], 'base64url');
    tag = Buffer.from(parts[2], 'base64url');
    if (iv.length !== 12 || tag.length !== 16) throw new Error('invalid_lengths');
  } catch {
    throw new TinCryptoError('TIN_CIPHERTEXT_INVALID', 'Stored Encrypted TIN Envelope Could Not Be Decoded');
  }

  const aad = buildTinAad({ venueId });
  for (const master of ring) {
    try {
      const key = deriveTinSubkey(master, 'tin-aes-gcm-v1');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
      return normalizeTinDigits(plain);
    } catch {
      // Try previous rotation key if present
    }
  }

  throw new TinCryptoError('TIN_DECRYPT_FAILED', 'Stored Encrypted TIN Failed Integrity Verification');
}

/**
 * Strip `tin_ciphertext_v1` and `tin_hmac_sha256` from any tax event record
 * before sending over an API response.
 * @param {any} row
 */
export function sanitizeTaxEventRecord(row) {
  if (!row || typeof row !== 'object') return row;
  const {
    tin_ciphertext_v1,
    tin_hmac_sha256: _hmac,
    ...safe
  } = row;
  return {
    ...safe,
    has_encrypted_tin: Boolean(tin_ciphertext_v1),
  };
}

export default {
  TIN_KEY_ENV,
  TIN_KEY_PREVIOUS_ENV,
  TinCryptoError,
  normalizeTinDigits,
  extractTinLast4,
  computeTinHmacSha256,
  encryptTinV1,
  decryptTinV1,
  sanitizeTaxEventRecord,
};
