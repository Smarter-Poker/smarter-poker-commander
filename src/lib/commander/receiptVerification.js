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
export const RECEIPT_KINDS = Object.freeze(['hh', 'award', 'comp', 'drawing', 'jackpot', 'perk', 'cashier']);
export const SATELLITE_VOUCHER_VERSION = 'SAT1';
export const SATELLITE_VOUCHER_SUBKEY_LABEL = 'satellite-voucher-v1';
export const BOUNTY_ENVELOPE_VERSION = 'BOUNTY1';
export const BOUNTY_ENVELOPE_SUBKEY_LABEL = 'bounty-envelope-v1';
export const CUSTODY_TICKET_VERSION = 'CUST1';
export const CUSTODY_TICKET_SUBKEY_LABEL = 'custody-ticket-v1';
export const CUSTODY_TICKET_TYPES = Object.freeze(['table_fill', 'table_credit', 'chip_runner', 'drop_box']);
export const SEAT_READY_PASS_VERSION = 'SEATREADY1';
export const SEAT_READY_PASS_SUBKEY_LABEL = 'seat-ready-pass-v1';
export const DEFAULT_SIGNING_KID = 'k1';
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
  cashier: 'cashier',
  cage: 'cashier',
  cash_transaction: 'cashier',
  buy_in: 'cashier',
  cash_out: 'cashier',
});

/** Normalize a receipt kind alias into the canonical short token code, or null. */
export function normalizeReceiptKind(kind) {
  const key = String(kind || '').trim().toLowerCase();
  return KIND_ALIASES[key] || null;
}

function normalizeVenueId(venueId) {
  if (venueId === null || venueId === undefined) return null;
  if (typeof venueId === 'number') {
    return Number.isSafeInteger(venueId) && venueId > 0 ? venueId : null;
  }
  const str = String(venueId).trim();
  if (!str || str.length > 64) return null;
  if (/^-?\d+(\.\d+)?$/.test(str)) {
    if (!/^\d+$/.test(str)) return null;
    const n = Number(str);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(str) ? str : null;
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

// MUST match auth.js deriveSessionSubkey (`subkey|${label}`) so zero-downtime
// rotation via COMMANDER_STAFF_SESSION_SECRET_PREVIOUS or COMMANDER_RECEIPT_SIGNING_KEYS
// derives byte-identical subkeys for pre-rotation tokens.
function deriveRingSubkey(rawSecret, label) {
  return crypto
    .createHmac('sha256', String(rawSecret))
    .update(`subkey|${label}`, 'utf8')
    .digest();
}

/**
 * Resolve zero-downtime HMAC signing keyring for a given subkey label.
 * Supports:
 *  - `COMMANDER_RECEIPT_SIGNING_KEYS`: JSON object `{"k2":"secret2","k1":"secret1"}`
 *    or CSV `k2:secret2,k1:secret1` (first entry is active unless `COMMANDER_RECEIPT_ACTIVE_KID` is set)
 *  - `COMMANDER_STAFF_SESSION_SECRET_PREVIOUS`: retired verification-only fallback secret (`kid: 'prev'`)
 *  - Primary `deriveSessionSubkey(label)` (`kid: 'k1'`) always included as default/fallback.
 */
export function getSigningKeyRing(label) {
  const entries = [];
  const seenKids = new Set();

  const rawRing = String(process.env.COMMANDER_RECEIPT_SIGNING_KEYS || '').trim();
  if (rawRing) {
    let parsedEntries = [];
    if (rawRing.startsWith('{')) {
      let obj;
      try {
        obj = JSON.parse(rawRing);
      } catch {
        throw new Error('Malformed COMMANDER_RECEIPT_SIGNING_KEYS JSON');
      }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        throw new Error('Invalid COMMANDER_RECEIPT_SIGNING_KEYS Object');
      }
      parsedEntries = Object.entries(obj);
    } else {
      parsedEntries = rawRing.split(',').map((item) => {
        const idx = item.indexOf(':');
        if (idx <= 0) return null;
        return [item.slice(0, idx).trim(), item.slice(idx + 1).trim()];
      }).filter(Boolean);
    }
    for (const [rawKid, secret] of parsedEntries) {
      const kid = String(rawKid || '').trim().slice(0, 24);
      if (!kid || !secret || seenKids.has(kid)) continue;
      seenKids.add(kid);
      entries.push({ kid, key: deriveRingSubkey(secret, label), isPrimary: false });
    }
  }

  let primaryKey = null;
  try {
    primaryKey = deriveSessionSubkey(label);
  } catch {
    if (entries.length === 0) throw new Error('Signing Key Unavailable');
  }
  if (primaryKey && !seenKids.has(DEFAULT_SIGNING_KID)) {
    seenKids.add(DEFAULT_SIGNING_KID);
    entries.push({ kid: DEFAULT_SIGNING_KID, key: primaryKey, isPrimary: entries.length === 0 });
  }

  const prevSecret = String(process.env.COMMANDER_STAFF_SESSION_SECRET_PREVIOUS || '').trim();
  if (prevSecret && !seenKids.has('prev')) {
    seenKids.add('prev');
    entries.push({ kid: 'prev', key: deriveRingSubkey(prevSecret, label), isPrimary: false });
  }

  const activeKidOverride = String(process.env.COMMANDER_RECEIPT_ACTIVE_KID || '').trim();
  const activeIdx = activeKidOverride
    ? entries.findIndex((e) => e.kid === activeKidOverride)
    : 0;
  if (activeKidOverride && activeIdx < 0) {
    throw new Error(`Unknown COMMANDER_RECEIPT_ACTIVE_KID: ${activeKidOverride}`);
  }
  const resolvedActiveIdx = activeIdx >= 0 ? activeIdx : 0;

  return entries.map((e, idx) => ({
    kid: e.kid,
    key: e.key,
    active: idx === resolvedActiveIdx,
  }));
}

function getActiveSigningEntry(label) {
  const ring = getSigningKeyRing(label);
  const active = ring.find((e) => e.active) || ring[0];
  if (!active) throw new Error('Signing Key Unavailable');
  return active;
}

function verifyHmacAcrossRing(label, signingInput, sigB64, preferredKid = null) {
  let ring;
  try {
    ring = getSigningKeyRing(label);
  } catch {
    return { matched: false, reason: 'SIGNING_KEY_UNAVAILABLE' };
  }
  let givenBuf;
  try {
    givenBuf = Buffer.from(sigB64, 'base64url');
  } catch {
    return { matched: false, reason: 'INVALID_SIGNATURE' };
  }
  if (givenBuf.toString('base64url') !== sigB64) {
    return { matched: false, reason: 'SIGNATURE_MISMATCH' };
  }

  // Try preferred kid first (if embedded in payload), then every remaining key in ring.
  const ordered = preferredKid
    ? [
        ...ring.filter((e) => e.kid === preferredKid),
        ...ring.filter((e) => e.kid !== preferredKid),
      ]
    : ring;

  for (const entry of ordered) {
    const expectedBuf = crypto
      .createHmac('sha256', entry.key)
      .update(signingInput, 'utf8')
      .digest();
    if (expectedBuf.length === givenBuf.length && crypto.timingSafeEqual(expectedBuf, givenBuf)) {
      return {
        matched: true,
        kid: entry.kid,
        rotatedKeyUsed: !entry.active,
      };
    }
  }
  return { matched: false, reason: 'SIGNATURE_MISMATCH' };
}

function extractPayloadKid(payloadB64) {
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (parsed && typeof parsed.kid === 'string' && parsed.kid.trim()) {
      return parsed.kid.trim().slice(0, 24);
    }
  } catch { /* ignore */ }
  return null;
}

function signingKey() {
  return getActiveSigningEntry(RECEIPT_SUBKEY_LABEL).key;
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

  const activeEntry = getActiveSigningEntry(RECEIPT_SUBKEY_LABEL);
  const payload = {
    k: resolvedKind,
    id: resolvedId,
    v: resolvedVenue,
    a: resolvedAmountCents,
    ...(activeEntry.kid !== DEFAULT_SIGNING_KID ? { kid: activeEntry.kid } : {}),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', activeEntry.key)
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

  const sigCheck = verifyHmacAcrossRing(
    RECEIPT_SUBKEY_LABEL,
    `${version}.${payloadB64}`,
    sigB64,
    extractPayloadKid(payloadB64),
  );
  if (!sigCheck.matched) {
    return { valid: false, reason: sigCheck.reason };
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
    ...(sigCheck.rotatedKeyUsed || sigCheck.kid !== DEFAULT_SIGNING_KID
      ? { kid: sigCheck.kid, rotatedKeyUsed: sigCheck.rotatedKeyUsed }
      : {}),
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

function satelliteSigningKey() {
  return getActiveSigningEntry(SATELLITE_VOUCHER_SUBKEY_LABEL).key;
}

function bountySigningKey() {
  return getActiveSigningEntry(BOUNTY_ENVELOPE_SUBKEY_LABEL).key;
}

/**
 * Sign a tamper-evident Satellite Seat Voucher QR token: `SAT1.<payload_b64url>.<sig_b64url>`.
 * Payload schema: `{ id, c, v, st, tt, a }` (ticketId, voucherCode, venueId, sourceTournamentId, targetTournamentId, amountCents).
 */
export function signSatelliteVoucherToken({
  ticketId,
  id,
  voucherCode,
  c,
  venueId,
  v,
  sourceTournamentId,
  st,
  targetTournamentId = null,
  tt = null,
  amountCents,
  a,
  buyinValue,
} = {}) {
  const resolvedId = String(id ?? ticketId ?? '').trim();
  const resolvedCode = String(c ?? voucherCode ?? '').trim().toUpperCase();
  if (!resolvedId || resolvedId.length > MAX_ID_LENGTH) {
    throw new Error('Valid Satellite Ticket ID Required');
  }
  if (!/^SAT-[A-Z0-9-]{4,64}$/.test(resolvedCode)) {
    throw new Error('Valid Satellite Voucher Code Required');
  }
  const resolvedVenue = normalizeVenueId(v ?? venueId);
  if (resolvedVenue === null) {
    throw new Error('Valid Venue ID Required');
  }
  const resolvedSource = String(st ?? sourceTournamentId ?? '').trim();
  if (!resolvedSource || resolvedSource.length > MAX_ID_LENGTH) {
    throw new Error('Valid Source Tournament ID Required');
  }
  const rawTarget = tt ?? targetTournamentId;
  const resolvedTarget = rawTarget !== null && rawTarget !== undefined && String(rawTarget).trim()
    ? String(rawTarget).trim().slice(0, MAX_ID_LENGTH)
    : null;
  const resolvedAmountCents = normalizeAmountCents(a ?? amountCents, buyinValue ?? 0);
  if (resolvedAmountCents === null) {
    throw new Error('Valid Non-Negative Amount Cents Required');
  }

  const activeEntry = getActiveSigningEntry(SATELLITE_VOUCHER_SUBKEY_LABEL);
  const payload = {
    id: resolvedId,
    c: resolvedCode,
    v: resolvedVenue,
    st: resolvedSource,
    ...(resolvedTarget ? { tt: resolvedTarget } : {}),
    a: resolvedAmountCents,
    ...(activeEntry.kid !== DEFAULT_SIGNING_KID ? { kid: activeEntry.kid } : {}),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', activeEntry.key)
    .update(`${SATELLITE_VOUCHER_VERSION}.${payloadB64}`, 'utf8')
    .digest('base64url');
  return `${SATELLITE_VOUCHER_VERSION}.${payloadB64}.${sigB64}`;
}

/**
 * Verify a signed `SAT1.<payload_b64url>.<sig_b64url>` Satellite Seat Voucher token.
 * Fails closed and never throws.
 */
export function verifySatelliteVoucherToken(rawToken) {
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
  if (version !== SATELLITE_VOUCHER_VERSION || !B64URL_RE.test(payloadB64) || !B64URL_RE.test(sigB64)) {
    return { valid: false, reason: 'INVALID_TOKEN_FORMAT' };
  }
  const sigCheck = verifyHmacAcrossRing(
    SATELLITE_VOUCHER_SUBKEY_LABEL,
    `${version}.${payloadB64}`,
    sigB64,
    extractPayloadKid(payloadB64),
  );
  if (!sigCheck.matched) {
    return { valid: false, reason: sigCheck.reason };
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
  const id = typeof parsed.id === 'string' && parsed.id.trim().length > 0 && parsed.id.trim().length <= MAX_ID_LENGTH
    ? parsed.id.trim()
    : null;
  const c = typeof parsed.c === 'string' && /^SAT-[A-Z0-9-]{4,64}$/.test(parsed.c.trim())
    ? parsed.c.trim()
    : null;
  const v = normalizeVenueId(parsed.v);
  const st = typeof parsed.st === 'string' && parsed.st.trim().length > 0 && parsed.st.trim().length <= MAX_ID_LENGTH
    ? parsed.st.trim()
    : null;
  const tt = typeof parsed.tt === 'string' && parsed.tt.trim()
    ? parsed.tt.trim().slice(0, MAX_ID_LENGTH)
    : null;
  const a = Number.isInteger(parsed.a) && parsed.a >= 0 && Number.isSafeInteger(parsed.a) ? parsed.a : null;
  if (!id || !c || v === null || !st || a === null) {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }
  return {
    valid: true,
    kid: sigCheck.kid,
    rotatedKeyUsed: sigCheck.rotatedKeyUsed,
    payload: { id, c, v, st, ...(tt ? { tt } : {}), a },
  };
}

/**
 * Sign a tamper-evident Mystery Bounty Envelope QR token: `BOUNTY1.<payload_b64url>.<sig_b64url>`.
 * Payload schema: `{ c, v, t, ti }` (envelopeCode, venueId, tournamentId, optional tierIndex).
 */
export function signBountyEnvelopeToken({
  envelopeCode,
  c,
  venueId,
  v,
  tournamentId,
  t,
  tierIndex = null,
  ti = null,
} = {}) {
  const resolvedCode = String(c ?? envelopeCode ?? '').trim().toUpperCase();
  if (!/^BOUNTY-[A-Z0-9-]{3,64}$/.test(resolvedCode)) {
    throw new Error('Valid Bounty Envelope Code Required');
  }
  const resolvedVenue = normalizeVenueId(v ?? venueId);
  if (resolvedVenue === null) {
    throw new Error('Valid Venue ID Required');
  }
  const resolvedTournament = String(t ?? tournamentId ?? '').trim();
  if (!resolvedTournament || resolvedTournament.length > MAX_ID_LENGTH) {
    throw new Error('Valid Tournament ID Required');
  }
  const rawTier = ti ?? tierIndex;
  const resolvedTier = rawTier !== null
    && rawTier !== undefined
    && typeof rawTier !== 'boolean'
    && String(rawTier).trim() !== ''
    && Number.isInteger(Number(rawTier))
    && Number(rawTier) >= 0
    ? Number(rawTier)
    : null;
  const activeEntry = getActiveSigningEntry(BOUNTY_ENVELOPE_SUBKEY_LABEL);
  const payload = {
    c: resolvedCode,
    v: resolvedVenue,
    t: resolvedTournament,
    ...(resolvedTier !== null ? { ti: resolvedTier } : {}),
    ...(activeEntry.kid !== DEFAULT_SIGNING_KID ? { kid: activeEntry.kid } : {}),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', activeEntry.key)
    .update(`${BOUNTY_ENVELOPE_VERSION}.${payloadB64}`, 'utf8')
    .digest('base64url');
  return `${BOUNTY_ENVELOPE_VERSION}.${payloadB64}.${sigB64}`;
}

/**
 * Verify a signed `BOUNTY1.<payload_b64url>.<sig_b64url>` Mystery Bounty Envelope token.
 * Fails closed and never throws.
 */
export function verifyBountyEnvelopeToken(rawToken) {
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
  if (version !== BOUNTY_ENVELOPE_VERSION || !B64URL_RE.test(payloadB64) || !B64URL_RE.test(sigB64)) {
    return { valid: false, reason: 'INVALID_TOKEN_FORMAT' };
  }
  const sigCheck = verifyHmacAcrossRing(
    BOUNTY_ENVELOPE_SUBKEY_LABEL,
    `${version}.${payloadB64}`,
    sigB64,
    extractPayloadKid(payloadB64),
  );
  if (!sigCheck.matched) {
    return { valid: false, reason: sigCheck.reason };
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
  const c = typeof parsed.c === 'string' && /^BOUNTY-[A-Z0-9-]{3,64}$/.test(parsed.c.trim())
    ? parsed.c.trim()
    : null;
  const v = normalizeVenueId(parsed.v);
  const t = typeof parsed.t === 'string' && parsed.t.trim().length > 0 && parsed.t.trim().length <= MAX_ID_LENGTH
    ? parsed.t.trim()
    : null;
  const ti = parsed.ti === undefined || parsed.ti === null
    ? null
    : (Number.isInteger(parsed.ti) && parsed.ti >= 0 ? parsed.ti : NaN);
  if (!c || v === null || !t || Number.isNaN(ti)) {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }
  return {
    valid: true,
    kid: sigCheck.kid,
    rotatedKeyUsed: sigCheck.rotatedKeyUsed,
    payload: { c, v, t, ...(ti !== null ? { ti } : {}) },
  };
}

/**
 * Sign a tamper-evident 2-Scan Custody Ticket QR token: `CUST1.<payload_b64url>.<sig_b64url>`.
 * Payload schema: `{ id, t, v, tb, a, kid? }` (fill/seal id, type, venueId, tableNumber, amountCents).
 */
export function signCustodyTicketToken({
  id,
  ticketId,
  type,
  t,
  venueId,
  v,
  tableNumber,
  tb,
  amountCents,
  a,
  amount,
} = {}) {
  const resolvedId = String(id ?? ticketId ?? '').trim();
  if (!resolvedId || resolvedId.length > MAX_ID_LENGTH) {
    throw new Error('Valid Custody Ticket ID Required');
  }
  const resolvedType = String(t ?? type ?? '').trim().toLowerCase();
  if (!CUSTODY_TICKET_TYPES.includes(resolvedType)) {
    throw new Error('Valid Custody Ticket Type Required');
  }
  const resolvedVenue = normalizeVenueId(v ?? venueId);
  if (resolvedVenue === null) {
    throw new Error('Valid Venue ID Required');
  }
  const rawTable = Number(tb ?? tableNumber ?? 0);
  const resolvedTable = Number.isInteger(rawTable) && rawTable >= 0 ? rawTable : 0;
  const resolvedAmountCents = normalizeAmountCents(a ?? amountCents, amount ?? 0);
  if (resolvedAmountCents === null) {
    throw new Error('Valid Non-Negative Amount Cents Required');
  }
  const activeEntry = getActiveSigningEntry(CUSTODY_TICKET_SUBKEY_LABEL);
  const payload = {
    id: resolvedId,
    t: resolvedType,
    v: resolvedVenue,
    tb: resolvedTable,
    a: resolvedAmountCents,
    ...(activeEntry.kid !== DEFAULT_SIGNING_KID ? { kid: activeEntry.kid } : {}),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', activeEntry.key)
    .update(`${CUSTODY_TICKET_VERSION}.${payloadB64}`, 'utf8')
    .digest('base64url');
  return `${CUSTODY_TICKET_VERSION}.${payloadB64}.${sigB64}`;
}

/**
 * Verify a signed `CUST1.<payload_b64url>.<sig_b64url>` Custody Ticket token.
 * Fails closed and never throws.
 */
export function verifyCustodyTicketToken(rawToken) {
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
  if (version !== CUSTODY_TICKET_VERSION || !B64URL_RE.test(payloadB64) || !B64URL_RE.test(sigB64)) {
    return { valid: false, reason: 'INVALID_TOKEN_FORMAT' };
  }
  const sigCheck = verifyHmacAcrossRing(
    CUSTODY_TICKET_SUBKEY_LABEL,
    `${version}.${payloadB64}`,
    sigB64,
    extractPayloadKid(payloadB64),
  );
  if (!sigCheck.matched) {
    return { valid: false, reason: sigCheck.reason };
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
  const id = typeof parsed.id === 'string' && parsed.id.trim().length > 0 && parsed.id.trim().length <= MAX_ID_LENGTH
    ? parsed.id.trim()
    : null;
  const t = CUSTODY_TICKET_TYPES.includes(parsed.t) ? parsed.t : null;
  const v = normalizeVenueId(parsed.v);
  const tb = Number.isInteger(parsed.tb) && parsed.tb >= 0 ? parsed.tb : null;
  const a = Number.isInteger(parsed.a) && parsed.a >= 0 && Number.isSafeInteger(parsed.a) ? parsed.a : null;
  if (!id || !t || v === null || tb === null || a === null) {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }
  return {
    valid: true,
    kid: sigCheck.kid,
    rotatedKeyUsed: sigCheck.rotatedKeyUsed,
    payload: { id, t, v, tb, a },
  };
}

/**
 * Sign a short-lived SMS "Seat Ready" Express QR Pass: `SEATREADY1.<payload>.<sig>`.
 * Payload schema: `{ wid, v, t, exp, kid? }` (waitlistId, venueId, tableNumber, expEpochSec).
 */
export function signSeatReadyPassToken({
  waitlistId,
  wid,
  venueId,
  v,
  tableNumber = 0,
  t,
  ttlSeconds = 900,
  nowMs = Date.now(),
} = {}) {
  const resolvedWid = String(wid ?? waitlistId ?? '').trim();
  if (!resolvedWid || resolvedWid.length > MAX_ID_LENGTH) {
    throw new Error('Valid Waitlist ID Required');
  }
  const resolvedVenue = normalizeVenueId(v ?? venueId);
  if (resolvedVenue === null) {
    throw new Error('Valid Venue ID Required');
  }
  const rawTable = Number(t ?? tableNumber ?? 0);
  const resolvedTable = Number.isSafeInteger(rawTable) && rawTable >= 0 ? rawTable : 0;
  const rawTtl = Number(ttlSeconds);
  const safeTtl = Math.min(3600, Math.max(60, Math.round(Number.isFinite(rawTtl) ? rawTtl : 900)));
  const safeNowMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const exp = Math.floor(safeNowMs / 1000) + safeTtl;
  const activeEntry = getActiveSigningEntry(SEAT_READY_PASS_SUBKEY_LABEL);
  const payload = {
    wid: resolvedWid,
    v: resolvedVenue,
    t: resolvedTable,
    exp,
    ...(activeEntry.kid !== DEFAULT_SIGNING_KID ? { kid: activeEntry.kid } : {}),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', activeEntry.key)
    .update(`${SEAT_READY_PASS_VERSION}.${payloadB64}`, 'utf8')
    .digest('base64url');
  return `${SEAT_READY_PASS_VERSION}.${payloadB64}.${sigB64}`;
}

/**
 * Verify a short-lived `SEATREADY1.<payload>.<sig>` Express QR Pass.
 * Enforces constant-time HMAC verification and expiry (`exp`). Fails closed.
 */
export function verifySeatReadyPassToken(rawToken, options = {}) {
  const safeOpts = options && typeof options === 'object' ? options : {};
  const rawNow = safeOpts.nowMs === undefined ? Date.now() : Number(safeOpts.nowMs);
  if (!Number.isFinite(rawNow)) return { valid: false, reason: 'INVALID_TIME' };
  const nowMs = rawNow;
  if (typeof rawToken !== 'string') return { valid: false, reason: 'MISSING_TOKEN' };
  const token = rawToken.trim();
  if (!token || token.length > MAX_TOKEN_LENGTH) return { valid: false, reason: 'INVALID_TOKEN_FORMAT' };
  const parts = token.split('.');
  if (parts.length !== 3) return { valid: false, reason: 'INVALID_TOKEN_FORMAT' };
  const [version, payloadB64, sigB64] = parts;
  if (version !== SEAT_READY_PASS_VERSION || !B64URL_RE.test(payloadB64) || !B64URL_RE.test(sigB64)) {
    return { valid: false, reason: 'INVALID_TOKEN_FORMAT' };
  }
  const sigCheck = verifyHmacAcrossRing(
    SEAT_READY_PASS_SUBKEY_LABEL,
    `${version}.${payloadB64}`,
    sigB64,
    extractPayloadKid(payloadB64),
  );
  if (!sigCheck.matched) return { valid: false, reason: sigCheck.reason };
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }
  const wid = typeof parsed.wid === 'string' && parsed.wid.trim() && parsed.wid.trim().length <= MAX_ID_LENGTH
    ? parsed.wid.trim()
    : null;
  const v = normalizeVenueId(parsed.v);
  const t = Number.isSafeInteger(parsed.t) && parsed.t >= 0 ? parsed.t : null;
  const exp = Number.isSafeInteger(parsed.exp) && parsed.exp > 0 ? parsed.exp : null;
  if (!wid || v === null || t === null || exp === null) {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }
  if (exp < Math.floor(nowMs / 1000)) {
    return { valid: false, reason: 'EXPIRED_TOKEN' };
  }
  return {
    valid: true,
    kid: sigCheck.kid,
    rotatedKeyUsed: sigCheck.rotatedKeyUsed,
    payload: { wid, v, t, exp },
  };
}

/**
 * Sign a deterministic End-of-Shift Scan Reconciliation summary digest.
 */
export function signScanReconciliationDigest(canonicalPayloadString) {
  const raw = String(canonicalPayloadString || '');
  const sha256 = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  const activeEntry = getActiveSigningEntry('scan-reconciliation-v1');
  const signature = crypto
    .createHmac('sha256', activeEntry.key)
    .update(`recon-v1:${sha256}`, 'utf8')
    .digest('base64url');
  return {
    kid: activeEntry.kid,
    sha256,
    signature,
    algorithm: 'HMAC-SHA256',
  };
}

export default {
  RECEIPT_TOKEN_VERSION,
  RECEIPT_SUBKEY_LABEL,
  RECEIPT_KINDS,
  DEFAULT_SIGNING_KID,
  VERIFY_RECEIPT_PATH,
  DEFAULT_COMMANDER_PUBLIC_ORIGIN,
  getSigningKeyRing,
  normalizeReceiptKind,
  signReceiptVerificationToken,
  verifyReceiptVerificationToken,
  resolveReceiptPublicOrigin,
  buildReceiptQrSvgDataUrl,
  buildReceiptVerificationUrl,
  createSignedReceiptVerification,
  SATELLITE_VOUCHER_VERSION,
  SATELLITE_VOUCHER_SUBKEY_LABEL,
  signSatelliteVoucherToken,
  verifySatelliteVoucherToken,
  BOUNTY_ENVELOPE_VERSION,
  BOUNTY_ENVELOPE_SUBKEY_LABEL,
  signBountyEnvelopeToken,
  verifyBountyEnvelopeToken,
  CUSTODY_TICKET_VERSION,
  CUSTODY_TICKET_SUBKEY_LABEL,
  CUSTODY_TICKET_TYPES,
  signCustodyTicketToken,
  verifyCustodyTicketToken,
  SEAT_READY_PASS_VERSION,
  SEAT_READY_PASS_SUBKEY_LABEL,
  signSeatReadyPassToken,
  verifySeatReadyPassToken,
  signScanReconciliationDigest,
};
