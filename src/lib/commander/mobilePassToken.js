/**
 * Rotating Signed Mobile Member Pass QR Tokens (Server-Only)
 *
 * Keeps printed physical plastic/thermal member cards static (`CMD-<venue>-<token>`),
 * while providing anti-screenshot time-windowed HMAC-SHA256 QR tokens for mobile
 * phone passes (`/commander/check-in/[code]`):
 *
 *   CMDV2.<venueId>.<memberId>.<window60s>.<sig16hex>
 *
 * Security properties:
 *  - Derived subkey via `deriveSessionSubkey('mobile-pass-qr-v1')` (never hardcoded).
 *  - Verified with `crypto.timingSafeEqual`.
 *  - Strictly binds venueId + memberId + 60s rolling window (tolerance +-1 window
 *    so clock edge transitions never false-fail legitimate live scans, while
 *    screenshots sent to another person expire within ~2 minutes).
 */
import crypto from 'node:crypto';
import { deriveSessionSubkey } from './auth';

export const MOBILE_PASS_PREFIX = 'CMDV2';
export const MOBILE_PASS_WINDOW_SECONDS = 60;
const MOBILE_PASS_SUBKEY_LABEL = 'mobile-pass-qr-v1';
const MOBILE_PASS_TOKEN_RE = /^CMDV2\.([A-Za-z0-9_-]{1,32})\.([A-Za-z0-9-]{4,64})\.(\d{5,14})\.([a-f0-9]{16})$/i;

function computeSignature(venueId, memberId, windowIndex) {
  const key = deriveSessionSubkey(MOBILE_PASS_SUBKEY_LABEL);
  const payload = `${MOBILE_PASS_PREFIX}.${venueId}.${memberId}.${windowIndex}`;
  return crypto.createHmac('sha256', key).update(payload).digest('hex').slice(0, 16);
}

/**
 * Pure structural predicate for rotating mobile pass QR strings.
 */
export function isMobilePassTokenFormat(raw) {
  return MOBILE_PASS_TOKEN_RE.test(String(raw || '').trim());
}

/**
 * Mint a short-lived rotating mobile pass QR token for a verified member.
 */
export function mintMobilePassToken({ venueId, memberId, nowMs = Date.now() }) {
  const v = String(venueId ?? '').trim();
  const m = String(memberId ?? '').trim();
  if (!v || !m) {
    throw new Error('venueId and memberId are required to mint a mobile pass token');
  }
  const windowIndex = Math.floor(nowMs / (MOBILE_PASS_WINDOW_SECONDS * 1000));
  const sig = computeSignature(v, m, windowIndex);
  const token = `${MOBILE_PASS_PREFIX}.${v}.${m}.${windowIndex}.${sig}`;
  const windowEndMs = (windowIndex + 1) * MOBILE_PASS_WINDOW_SECONDS * 1000;
  return {
    token,
    window: windowIndex,
    expires_at: new Date(windowEndMs + MOBILE_PASS_WINDOW_SECONDS * 1000).toISOString(),
    refresh_seconds: Math.max(15, Math.ceil((windowEndMs - nowMs) / 1000)),
  };
}

/**
 * Verify a scanned rotating mobile pass QR token.
 * Fails closed on tampered signature, wrong venue, or expired window.
 */
export function verifyMobilePassToken(
  rawToken,
  { expectedVenueId = null, nowMs = Date.now(), toleranceWindows = 1 } = {}
) {
  const clean = String(rawToken || '').trim();
  const match = MOBILE_PASS_TOKEN_RE.exec(clean);
  if (!match) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_MOBILE_PASS',
      error: 'Invalid Mobile Pass QR Format',
    };
  }
  const [, venueId, memberId, windowStr, suppliedSig] = match;
  if (
    expectedVenueId !== null &&
    expectedVenueId !== undefined &&
    String(venueId) !== String(expectedVenueId)
  ) {
    return {
      ok: false,
      status: 403,
      code: 'CARD_OTHER_VENUE',
      error: 'This Mobile Pass Belongs To A Different Club',
    };
  }

  const parsedWindow = Number.parseInt(windowStr, 10);
  if (!Number.isSafeInteger(parsedWindow) || parsedWindow <= 0) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_MOBILE_PASS',
      error: 'Invalid Mobile Pass Window',
    };
  }

  let expectedSig;
  try {
    expectedSig = computeSignature(venueId, memberId, parsedWindow);
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'MOBILE_PASS_VERIFY_UNAVAILABLE',
      error: 'Mobile Pass Verification Is Temporarily Unavailable',
    };
  }

  const a = Buffer.from(suppliedSig.toLowerCase(), 'utf8');
  const b = Buffer.from(expectedSig.toLowerCase(), 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_MOBILE_PASS',
      error: 'Mobile Pass Signature Verification Failed',
    };
  }

  const currentWindow = Math.floor(nowMs / (MOBILE_PASS_WINDOW_SECONDS * 1000));
  if (Math.abs(currentWindow - parsedWindow) > toleranceWindows) {
    return {
      ok: false,
      status: 403,
      code: 'MOBILE_PASS_EXPIRED',
      error: 'Mobile Pass QR Expired. Ask Player To Refresh Their Phone Pass.',
    };
  }

  return {
    ok: true,
    venueId,
    memberId,
    window: parsedWindow,
  };
}
