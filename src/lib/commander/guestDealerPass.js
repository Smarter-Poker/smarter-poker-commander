/**
 * Time-Boxed Guest / Tournament Series Dealer Pass Signer & Verifier (2026-12-15)
 *
 * Format: `GUEST-DEALER.<base64url(payloadJson)>.<base64url(hmacSha256)>`
 * Uses HMAC-SHA256 with `COMMANDER_PIN_SESSION_SECRET` so traveling series
 * dealers get a cryptographically signed, venue-scoped, auto-expiring QR pass
 * without polluting permanent staff rows or requiring a schema migration.
 */
import crypto from 'crypto';

export const GUEST_DEALER_PASS_PREFIX = 'GUEST-DEALER.';
const MAX_PASS_DURATION_DAYS = 60;

function getSecret() {
  return String(
    process.env.COMMANDER_PIN_SESSION_SECRET
    || process.env.SUPABASE_SERVICE_ROLE_KEY
    || 'dev-guest-dealer-pass-secret'
  );
}

function hmacSign(encodedPayload) {
  return crypto
    .createHmac('sha256', getSecret())
    .update(`${GUEST_DEALER_PASS_PREFIX}${encodedPayload}`)
    .digest('base64url');
}

export function isGuestDealerPassToken(raw) {
  return typeof raw === 'string' && raw.trim().startsWith(GUEST_DEALER_PASS_PREFIX);
}

export function signGuestDealerPass({
  venueId,
  dealerName,
  seriesName = 'Tournament Series',
  expiresAt,
  issuedBy = null,
} = {}) {
  const cleanName = String(dealerName || '').trim().slice(0, 80);
  if (!cleanName) throw new Error('Dealer Name Is Required');
  if (venueId === null || venueId === undefined || venueId === '') {
    throw new Error('Venue ID Is Required');
  }
  const expMs = new Date(expiresAt).getTime();
  const nowMs = Date.now();
  if (!Number.isFinite(expMs) || expMs <= nowMs) {
    throw new Error('Expiration Must Be In The Future');
  }
  if (expMs - nowMs > MAX_PASS_DURATION_DAYS * 24 * 60 * 60 * 1000) {
    throw new Error(`Guest Dealer Pass Cannot Exceed ${MAX_PASS_DURATION_DAYS} Days`);
  }

  const payload = {
    v: 1,
    vid: String(venueId),
    name: cleanName,
    series: String(seriesName || 'Tournament Series').trim().slice(0, 60),
    exp: expMs,
    iat: nowMs,
    by: issuedBy ? String(issuedBy).slice(0, 64) : null,
    jti: crypto.randomBytes(6).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = hmacSign(encoded);
  return {
    token: `${GUEST_DEALER_PASS_PREFIX}${encoded}.${sig}`,
    payload,
  };
}

export function verifyGuestDealerPass(rawToken, expectedVenueId, nowMs = Date.now()) {
  const raw = String(rawToken || '').trim();
  if (!raw.startsWith(GUEST_DEALER_PASS_PREFIX)) {
    return { ok: false, status: 400, code: 'INVALID_GUEST_PASS', error: 'Invalid Guest Dealer Pass Format' };
  }
  const rest = raw.slice(GUEST_DEALER_PASS_PREFIX.length);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0 || dotIdx === rest.length - 1) {
    return { ok: false, status: 400, code: 'INVALID_GUEST_PASS', error: 'Malformed Guest Dealer Pass' };
  }
  const encoded = rest.slice(0, dotIdx);
  const sig = rest.slice(dotIdx + 1);
  const expectedSig = hmacSign(encoded);
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, status: 403, code: 'INVALID_GUEST_PASS_SIGNATURE', error: 'Guest Dealer Pass Signature Is Invalid' };
  }

  let payload = null;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, status: 400, code: 'INVALID_GUEST_PASS', error: 'Corrupted Guest Dealer Pass Payload' };
  }

  if (expectedVenueId !== undefined && expectedVenueId !== null && String(payload.vid) !== String(expectedVenueId)) {
    return {
      ok: false,
      status: 403,
      code: 'CROSS_VENUE_BADGE',
      error: 'This Guest Dealer Pass Belongs To A Different Venue.',
    };
  }
  if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) <= nowMs) {
    return {
      ok: false,
      status: 403,
      code: 'GUEST_PASS_EXPIRED',
      error: 'This Series Dealer Pass Has Expired. Ask A Manager To Issue A New Pass.',
    };
  }

  return {
    ok: true,
    pass: {
      dealerName: String(payload.name || 'Guest Dealer').trim(),
      seriesName: String(payload.series || 'Tournament Series').trim(),
      venueId: payload.vid,
      expiresAt: new Date(Number(payload.exp)).toISOString(),
      passId: payload.jti || null,
    },
  };
}
