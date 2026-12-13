/**
 * Server-Only HMAC-Signed Must-Move / Table-Break Seat Transfer QR Tokens
 *
 * Format:
 *   SEAT-MOVE-V2-<venueId>-<fromTable>-<toTable>-<toSeat>-<memberId>-<expUnixSec>-<hmacHex>
 *
 * Security properties:
 *  - Uses `node:crypto` HMAC-SHA256 with a purpose-bound subkey derived from
 *    `COMMANDER_PIN_SESSION_SECRET` / `COMMANDER_STAFF_SESSION_SECRET` /
 *    `SUPABASE_JWT_SECRET`. Fails closed if no server signing secret is configured.
 *  - Short TTL (15 minutes default, capped at 4 hours) prevents replay of old slips.
 *  - Constant-time MAC verification via `crypto.timingSafeEqual`.
 *  - Kept strictly server-only so `src/lib/commander/hardwareWedge.js` remains
 *    100% browser-bundle-safe.
 */
import crypto from 'node:crypto';
import { parseSeatTransferToken } from './hardwareWedge';

export const SEAT_TRANSFER_DEFAULT_TTL_SEC = 15 * 60;
export const SEAT_TRANSFER_MAX_TTL_SEC = 4 * 60 * 60;
const SEAT_TRANSFER_SUBKEY_LABEL = 'seat-transfer-qr-v2';
const SAFE_MEMBER_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;

/**
 * Resolve the server HMAC signing secret from environment variables.
 * Fails closed (returns null) when no signing secret is configured.
 */
export function getSigningSecret(env = process.env) {
  const candidates = [
    env?.COMMANDER_PIN_SESSION_SECRET,
    env?.COMMANDER_STAFF_SESSION_SECRET,
    env?.SUPABASE_JWT_SECRET,
  ];
  for (const raw of candidates) {
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim();
    }
  }
  return null;
}

function deriveTransferSubkey(env = process.env) {
  const secret = getSigningSecret(env);
  if (!secret) {
    throw new Error('[seatTransferToken] No signing secret configured');
  }
  return crypto
    .createHmac('sha256', secret)
    .update(`subkey|${SEAT_TRANSFER_SUBKEY_LABEL}`, 'utf8')
    .digest();
}

function canonicalTransferBody({ venueId, fromTable, toTable, toSeat, memberId, exp }) {
  return `SEAT-MOVE-V2-${venueId}-${fromTable}-${toTable}-${toSeat}-${memberId}-${exp}`;
}

/**
 * Mint an HMAC-SHA256 signed `SEAT-MOVE-V2-...` token with short expiry.
 * Throws fail-closed on invalid parameters or missing signing secret.
 */
export function signSeatTransferToken({
  venueId,
  fromTable = 0,
  toTable,
  toSeat = 0,
  memberId,
  ttlSeconds = SEAT_TRANSFER_DEFAULT_TTL_SEC,
  nowMs = Date.now(),
  env = process.env,
} = {}) {
  const v = Number.parseInt(String(venueId ?? ''), 10);
  const f = Number.parseInt(String(fromTable ?? 0), 10);
  const t = Number.parseInt(String(toTable ?? ''), 10);
  const s = Number.parseInt(String(toSeat ?? 0), 10);
  const m = String(memberId ?? '').trim();

  if (!Number.isInteger(v) || v <= 0) {
    throw new Error('Valid Positive venueId Is Required');
  }
  if (!Number.isInteger(f) || f < 0 || f > 9999) {
    throw new Error('Valid Non-Negative fromTable Is Required');
  }
  if (!Number.isInteger(t) || t <= 0 || t > 9999) {
    throw new Error('Valid Positive toTable Is Required');
  }
  if (!Number.isInteger(s) || s < 0 || s > 99) {
    throw new Error('Valid Non-Negative toSeat Is Required');
  }
  if (!SAFE_MEMBER_ID_RE.test(m)) {
    throw new Error('Valid memberId Is Required');
  }

  const rawTtl = Number(ttlSeconds);
  const effectiveTtl = Number.isFinite(rawTtl) && rawTtl > 0
    ? Math.min(SEAT_TRANSFER_MAX_TTL_SEC, Math.floor(rawTtl))
    : SEAT_TRANSFER_DEFAULT_TTL_SEC;
  const exp = Math.floor(Number(nowMs) / 1000) + effectiveTtl;

  const key = deriveTransferSubkey(env);
  const body = canonicalTransferBody({
    venueId: v,
    fromTable: f,
    toTable: t,
    toSeat: s,
    memberId: m,
    exp,
  });
  const sig = crypto.createHmac('sha256', key).update(body, 'utf8').digest('hex');
  return `${body}-${sig}`;
}

/**
 * Verify a scanned seat transfer QR token (`SEAT-MOVE-V2-...`).
 * Rejects unsigned legacy v1 tokens, tampered signatures, expired tokens,
 * missing server secrets (503 fail-closed), cross-venue tokens (403), and
 * wrong destination table tokens (409). Never throws.
 */
export function verifySeatTransferToken(
  rawToken,
  {
    expectedVenueId = null,
    expectedToTable = null,
    nowMs = Date.now(),
    env = process.env,
  } = {}
) {
  const parsed = parseSeatTransferToken(rawToken);
  if (!parsed) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_TRANSFER_TOKEN',
      error: 'Invalid Seat Transfer Ticket Format',
    };
  }

  if (!parsed.signed) {
    return {
      ok: false,
      status: 403,
      code: 'UNSIGNED_TRANSFER_TOKEN',
      error: 'Unsigned Seat Transfer Tickets Are Not Accepted On Table Tablets',
    };
  }

  let key;
  try {
    key = deriveTransferSubkey(env);
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'TRANSFER_VERIFY_UNAVAILABLE',
      error: 'Seat Transfer Verification Is Temporarily Unavailable',
    };
  }

  const body = canonicalTransferBody({
    venueId: parsed.venueId,
    fromTable: parsed.fromTable,
    toTable: parsed.toTable,
    toSeat: parsed.toSeat ?? 0,
    memberId: parsed.memberId,
    exp: parsed.exp,
  });
  const expectedSig = crypto.createHmac('sha256', key).update(body, 'utf8').digest('hex');

  const givenBuf = Buffer.from(String(parsed.sig || '').toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (givenBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(givenBuf, expectedBuf)) {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_TRANSFER_SIGNATURE',
      error: 'Seat Transfer Ticket Signature Verification Failed',
    };
  }

  const nowSec = Math.floor(Number(nowMs) / 1000);
  if (!Number.isSafeInteger(parsed.exp) || parsed.exp < nowSec) {
    return {
      ok: false,
      status: 403,
      code: 'TRANSFER_TOKEN_EXPIRED',
      error: 'Seat Transfer Ticket Has Expired',
    };
  }

  if (
    expectedVenueId !== null
    && expectedVenueId !== undefined
    && String(parsed.venueId) !== String(expectedVenueId)
  ) {
    return {
      ok: false,
      status: 403,
      code: 'CARD_OTHER_VENUE',
      error: 'Transfer Ticket Belongs To A Different Club',
    };
  }

  if (
    expectedToTable !== null
    && expectedToTable !== undefined
    && Number(parsed.toTable) !== Number(expectedToTable)
  ) {
    return {
      ok: false,
      status: 409,
      code: 'WRONG_TRANSFER_TABLE',
      error: `Player Transfer Ticket Is Assigned To Table ${parsed.toTable}${parsed.toSeat ? ` Seat ${parsed.toSeat}` : ''}`,
      assigned_table_number: parsed.toTable,
      assigned_seat_number: parsed.toSeat || null,
    };
  }

  return {
    ok: true,
    transfer: parsed,
  };
}

export default {
  SEAT_TRANSFER_DEFAULT_TTL_SEC,
  SEAT_TRANSFER_MAX_TTL_SEC,
  getSigningSecret,
  signSeatTransferToken,
  verifySeatTransferToken,
};
