/**
 * Tamper-Evident Signed Receipt Verification Tokens (Server-Only)
 *
 * Mints and verifies compact HMAC-SHA256 receipt verification tokens:
 *   v1.<payload_b64url>.<sig_b64url>
 *
 * Payload schema:
 *   { k: 'hh' | 'award' | 'comp' | 'drawing' | 'jackpot' | 'perk', id: string, v: number | string, a: number }
 *
 * For 'perk' (a rewards store voucher, commander_reward_redemptions) `a` is the
 * points cost, not cents.
 *
 * The HMAC signing key is derived from the server's staff-session secret via
 * `deriveSessionSubkey('receipt-verification-v1')` (never hardcoded, never
 * shared across purposes, fails closed when no server secret is configured).
 */
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { deriveSessionSubkey } from './auth';

export const RECEIPT_TOKEN_VERSION = 'v1';
export const RECEIPT_SUBKEY_LABEL = 'receipt-verification-v1';
export const RECEIPT_KINDS = Object.freeze(['hh', 'award', 'comp', 'drawing', 'jackpot', 'perk']);
export const VERIFY_RECEIPT_PATH = '/commander/verify-receipt';
export const DEFAULT_COMMANDER_PUBLIC_ORIGIN = 'https://commander.smarter.poker';

const MAX_TOKEN_LENGTH = 1024;
const MAX_ID_LENGTH = 128;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

const KIND_ALIASES = Object.freeze({
  hh: 'hh',
  high_hand: 'hh',
  'high-hand': 'hh',
  award: 'award',
  promo: 'award',
  voucher: 'award',
  promo_voucher: 'award',
  promo_award: 'award',
  promotion_award: 'award',
  promotion: 'award',
  bad_beat: 'award',
  comp: 'comp',
  comp_voucher: 'comp',
  comp_log: 'comp',
  drawing: 'drawing',
  raffle: 'drawing',
  jackpot: 'jackpot',
  jackpot_pool: 'jackpot',
  jackpot_payout: 'jackpot',
  jackpot_ledger: 'jackpot',
  perk: 'perk',
  perk_voucher: 'perk',
  reward_store: 'perk',
});

/** Normalize a receipt kind alias into the canonical short token code, or null. */
export function normalizeReceiptKind(kind) {
  const key = String(kind || '').trim().toLowerCase();
  return KIND_ALIASES[key] || null;
}

function normalizeVenueId(venueId) {
  if (venueId === null || venueId === undefined) return null;
  if (typeof venueId === 'number') {
    return Number.isInteger(venueId) && venueId > 0 ? venueId : null;
  }
  const str = String(venueId).trim();
  if (!str || str.length > 64) return null;
  if (/^\d+$/.test(str)) {
    const n = Number(str);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return str;
}

function normalizeAmountCents(amountCents, amountDollars) {
  if (amountCents !== undefined && amountCents !== null && amountCents !== '') {
    const c = Number(amountCents);
    if (!Number.isFinite(c) || c < 0) return null;
    const rounded = Math.round(c);
    return Number.isSafeInteger(rounded) ? rounded : null;
  }
  if (amountDollars !== undefined && amountDollars !== null && amountDollars !== '') {
    const d = Number(amountDollars);
    if (!Number.isFinite(d) || d < 0) return null;
    const rounded = Math.round((d + Number.EPSILON) * 100);
    return Number.isSafeInteger(rounded) ? rounded : null;
  }
  return null;
}

function signingKey() {
  return deriveSessionSubkey(RECEIPT_SUBKEY_LABEL);
}

/**
 * Sign a compact receipt verification token: `v1.<payload_b64url>.<sig_b64url>`.
 * Throws on invalid inputs or missing server signing secret (fail-closed).
 */
export function signReceiptVerificationToken({
  kind,
  k,
  id,
  venueId,
  v,
  amountCents,
  a,
  amount,
} = {}) {
  const resolvedKind = normalizeReceiptKind(k ?? kind);
  if (!resolvedKind) {
    throw new Error('Invalid Receipt Kind');
  }
  const resolvedId = id !== null && id !== undefined ? String(id).trim() : '';
  if (!resolvedId || resolvedId.length > MAX_ID_LENGTH) {
    throw new Error('Valid Receipt ID Required');
  }
  const resolvedVenue = normalizeVenueId(v ?? venueId);
  if (resolvedVenue === null) {
    throw new Error('Valid Venue ID Required');
  }
  const resolvedAmountCents = normalizeAmountCents(a ?? amountCents, amount);
  if (resolvedAmountCents === null) {
    throw new Error('Valid Non-Negative Amount Cents Required');
  }

  const payload = {
    k: resolvedKind,
    id: resolvedId,
    v: resolvedVenue,
    a: resolvedAmountCents,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', signingKey())
    .update(`${RECEIPT_TOKEN_VERSION}.${payloadB64}`, 'utf8')
    .digest('base64url');

  return `${RECEIPT_TOKEN_VERSION}.${payloadB64}.${sigB64}`;
}

/**
 * Verify a signed receipt token using constant-time HMAC comparison.
 * Fails closed and never throws.
 *
 * @returns {{ valid: true, payload: { k: string, id: string, v: number|string, a: number } } | { valid: false, reason: string }}
 */
export function verifyReceiptVerificationToken(rawToken) {
  if (typeof rawToken !== 'string') {
    return { valid: false, reason: 'MISSING_TOKEN' };
  }
  const token = rawToken.trim();
  if (!token || token.length > MAX_TOKEN_LENGTH) {
    return { valid: false, reason: 'INVALID_TOKEN_FORMAT' };
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { valid: false, reason: 'INVALID_TOKEN_FORMAT' };
  }
  const [version, payloadB64, sigB64] = parts;
  if (version !== RECEIPT_TOKEN_VERSION || !B64URL_RE.test(payloadB64) || !B64URL_RE.test(sigB64)) {
    return { valid: false, reason: 'INVALID_TOKEN_FORMAT' };
  }

  let key;
  try {
    key = signingKey();
  } catch {
    return { valid: false, reason: 'SIGNING_KEY_UNAVAILABLE' };
  }

  let expectedBuf;
  let givenBuf;
  try {
    expectedBuf = crypto
      .createHmac('sha256', key)
      .update(`${version}.${payloadB64}`, 'utf8')
      .digest();
    givenBuf = Buffer.from(sigB64, 'base64url');
  } catch {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }

  if (
    expectedBuf.length !== givenBuf.length
    || givenBuf.toString('base64url') !== sigB64
    || !crypto.timingSafeEqual(expectedBuf, givenBuf)
  ) {
    return { valid: false, reason: 'SIGNATURE_MISMATCH' };
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }

  const k = RECEIPT_KINDS.includes(parsed.k) ? parsed.k : null;
  const id = typeof parsed.id === 'string' && parsed.id.trim().length > 0 && parsed.id.trim().length <= MAX_ID_LENGTH
    ? parsed.id.trim()
    : null;
  const v = normalizeVenueId(parsed.v);
  const a = Number.isInteger(parsed.a) && parsed.a >= 0 && Number.isSafeInteger(parsed.a) ? parsed.a : null;

  if (!k || !id || v === null || a === null) {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }

  return {
    valid: true,
    payload: { k, id, v, a },
  };
}

function cleanOrigin(rawOrigin) {
  const raw = String(rawOrigin || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1)$/.test(parsed.hostname)) {
      return '';
    }
    return parsed.origin;
  } catch {
    return '';
  }
}

/**
 * Resolve an absolute HTTPS public origin for phone-scannable receipt QR URLs.
 */
export function resolveReceiptPublicOrigin(origin = '') {
  const explicit = cleanOrigin(origin);
  if (explicit) return explicit;
  const envOrigin = cleanOrigin(
    process.env.COMMANDER_PUBLIC_ORIGIN || process.env.NEXT_PUBLIC_COMMANDER_ORIGIN || ''
  );
  return envOrigin || DEFAULT_COMMANDER_PUBLIC_ORIGIN;
}

/**
 * Synchronously build a crisp monochrome SVG data URL for a QR payload using
 * the installed `qrcode` library (zero canvas/DOM dependency).
 */
export function buildReceiptQrSvgDataUrl(payload) {
  const text = String(payload || '').trim();
  if (!text) return '';
  try {
    const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
    const size = modules.size;
    const quiet = 2;
    const dim = size + quiet * 2;
    const pathParts = [];
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (modules.get(x, y)) {
          pathParts.push(`M${x + quiet},${y + quiet}h1v1h-1z`);
        }
      }
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff"/><path d="${pathParts.join('')}" fill="#000000"/></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  } catch {
    return '';
  }
}

/**
 * Build an absolute phone-scannable verification URL for QR codes and printed
 * receipts: `https://<origin>/commander/verify-receipt?t=<token>`.
 */
export function buildReceiptVerificationUrl(token, origin = '') {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken) return '';
  const path = `${VERIFY_RECEIPT_PATH}?t=${encodeURIComponent(cleanToken)}`;
  const safeOrigin = resolveReceiptPublicOrigin(origin);
  return `${safeOrigin}${path}`;
}

/**
 * Safe helper that mints token, absolute verification URL, and inline SVG QR
 * data URL, returning null if inputs are invalid or no signing secret exists.
 */
export function createSignedReceiptVerification(params, origin = '') {
  try {
    const token = signReceiptVerificationToken(params);
    const url = buildReceiptVerificationUrl(token, origin);
    const verification_qr_data_url = buildReceiptQrSvgDataUrl(url);
    return { token, url, qr_payload: url, verification_qr_data_url };
  } catch {
    return null;
  }
}

export default {
  RECEIPT_TOKEN_VERSION,
  RECEIPT_SUBKEY_LABEL,
  RECEIPT_KINDS,
  VERIFY_RECEIPT_PATH,
  DEFAULT_COMMANDER_PUBLIC_ORIGIN,
  normalizeReceiptKind,
  signReceiptVerificationToken,
  verifyReceiptVerificationToken,
  resolveReceiptPublicOrigin,
  buildReceiptQrSvgDataUrl,
  buildReceiptVerificationUrl,
  createSignedReceiptVerification,
};
