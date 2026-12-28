/**
 * Cage Express Pay QR Token Signer & Verifier (P4-26)
 *
 * Format:
 *   `EXPR1.<base64urlPayload>.<hmacSha256Hex>`
 *
 * Signed with `SUPABASE_JWT_SECRET` and verified in constant time via
 * `crypto.timingSafeEqual`.
 *
 * Required payload fields:
 *   `{ reservationId, venueId, tournamentId, buyinCents, feeCents, expiresAtMs }`
 */
import crypto from 'node:crypto';

export const EXPRESS_PAY_QR_PREFIX = 'EXPR1';
const TOKEN_RE = /^EXPR1\.([A-Za-z0-9_-]+)\.([0-9a-fA-F]{64})$/;

function resolveExpressSigningSecret(explicitSecret = null) {
  const raw = explicitSecret !== null && explicitSecret !== undefined
    ? String(explicitSecret)
    : String(process.env.SUPABASE_JWT_SECRET || '');
  const trimmed = raw.trim();
  if (trimmed.length < 16) {
    return null;
  }
  return trimmed;
}

export function computeExpressPayHmacHex(encodedPayload, secret) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${EXPRESS_PAY_QR_PREFIX}.${encodedPayload}`, 'utf8')
    .digest('hex');
}

/**
 * Mints a signed `EXPR1.<base64urlPayload>.<hmacSha256Hex>` QR token.
 */
export function mintExpressPayToken(payload = {}, opts = {}) {
  const secret = resolveExpressSigningSecret(opts.secret);
  if (!secret) {
    throw new Error('SUPABASE_JWT_SECRET Is Required To Sign Express Pay QR Tokens');
  }

  const reservationId = String(payload?.reservationId || '').trim();
  const venueId = Number(payload?.venueId);
  const tournamentId = String(payload?.tournamentId || '').trim();
  const buyinCents = Number(payload?.buyinCents);
  const feeCents = Number(payload?.feeCents ?? 0);
  const expiresAtMs = Number(payload?.expiresAtMs);

  if (!reservationId) throw new Error('reservationId Is Required');
  if (!Number.isInteger(venueId) || venueId <= 0) throw new Error('Valid Positive Integer venueId Is Required');
  if (!tournamentId) throw new Error('tournamentId Is Required');
  if (!Number.isInteger(buyinCents) || buyinCents < 0) throw new Error('Valid Non-Negative Integer buyinCents Is Required');
  if (!Number.isInteger(feeCents) || feeCents < 0) throw new Error('Valid Non-Negative Integer feeCents Is Required');
  if (!Number.isInteger(expiresAtMs) || expiresAtMs <= 0) throw new Error('Valid Integer expiresAtMs Is Required');

  const canonicalPayload = {
    reservationId,
    venueId,
    tournamentId,
    buyinCents,
    feeCents,
    expiresAtMs,
  };

  const encodedPayload = Buffer.from(JSON.stringify(canonicalPayload), 'utf8').toString('base64url');
  const hmacHex = computeExpressPayHmacHex(encodedPayload, secret);
  return `${EXPRESS_PAY_QR_PREFIX}.${encodedPayload}.${hmacHex}`;
}

/**
 * Verifies an `EXPR1.<base64urlPayload>.<hmacSha256Hex>` QR token in constant time.
 */
export function verifyExpressPayToken(token, opts = {}) {
  const secret = resolveExpressSigningSecret(opts.secret);
  if (!secret) {
    return {
      valid: false,
      code: 'SIGNING_KEY_UNAVAILABLE',
      error: 'Express Pay Verification Signing Key Is Unavailable',
      payload: null,
    };
  }

  if (typeof token !== 'string') {
    return {
      valid: false,
      code: 'MALFORMED_TOKEN',
      error: 'Express Pay QR Token Must Be A String',
      payload: null,
    };
  }

  const match = token.trim().match(TOKEN_RE);
  if (!match) {
    return {
      valid: false,
      code: 'MALFORMED_TOKEN',
      error: 'Invalid Express Pay QR Token Format',
      payload: null,
    };
  }

  const [, encodedPayload, providedHmacRaw] = match;
  const providedHex = providedHmacRaw.toLowerCase();
  const expectedHex = computeExpressPayHmacHex(encodedPayload, secret);

  const bufA = Buffer.from(providedHex, 'utf8');
  const bufB = Buffer.from(expectedHex, 'utf8');
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return {
      valid: false,
      code: 'INVALID_SIGNATURE',
      error: 'Express Pay QR Signature Verification Failed',
      payload: null,
    };
  }

  let parsed = null;
  try {
    const jsonText = Buffer.from(encodedPayload, 'base64url').toString('utf8');
    parsed = JSON.parse(jsonText);
  } catch {
    return {
      valid: false,
      code: 'INVALID_PAYLOAD',
      error: 'Express Pay QR Payload Could Not Be Decoded',
      payload: null,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      valid: false,
      code: 'INVALID_PAYLOAD',
      error: 'Express Pay QR Payload Is Invalid',
      payload: null,
    };
  }

  const reservationId = String(parsed.reservationId || '').trim();
  const venueId = Number(parsed.venueId);
  const tournamentId = String(parsed.tournamentId || '').trim();
  const buyinCents = Number(parsed.buyinCents);
  const feeCents = Number(parsed.feeCents);
  const expiresAtMs = Number(parsed.expiresAtMs);

  if (
    !reservationId
    || !Number.isInteger(venueId) || venueId <= 0
    || !tournamentId
    || !Number.isInteger(buyinCents) || buyinCents < 0
    || !Number.isInteger(feeCents) || feeCents < 0
    || !Number.isInteger(expiresAtMs) || expiresAtMs <= 0
  ) {
    return {
      valid: false,
      code: 'INVALID_PAYLOAD_FIELDS',
      error: 'Express Pay QR Payload Is Missing Required Fields',
      payload: null,
    };
  }

  const nowMs = opts.nowMs !== undefined ? Number(opts.nowMs) : Date.now();
  if (expiresAtMs <= nowMs) {
    return {
      valid: false,
      code: 'TOKEN_EXPIRED',
      error: 'Express Pay QR Token Has Expired',
      payload: { reservationId, venueId, tournamentId, buyinCents, feeCents, expiresAtMs },
    };
  }

  if (opts.expectedVenueId !== undefined && opts.expectedVenueId !== null && Number(opts.expectedVenueId) !== venueId) {
    return {
      valid: false,
      code: 'VENUE_MISMATCH',
      error: 'Express Pay QR Token Belongs To Another Venue',
      payload: null,
    };
  }

  if (
    opts.expectedTournamentId !== undefined
    && opts.expectedTournamentId !== null
    && String(opts.expectedTournamentId).trim() !== tournamentId
  ) {
    return {
      valid: false,
      code: 'TOURNAMENT_MISMATCH',
      error: 'Express Pay QR Token Belongs To Another Tournament',
      payload: null,
    };
  }

  return {
    valid: true,
    code: 'VERIFIED',
    error: null,
    hmacHex: expectedHex,
    payload: {
      reservationId,
      venueId,
      tournamentId,
      buyinCents,
      feeCents,
      expiresAtMs,
    },
  };
}
