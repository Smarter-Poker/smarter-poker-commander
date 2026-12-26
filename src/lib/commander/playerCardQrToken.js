/**
 * Rotating Signed Smarter.Poker Player Card QR Token (`CMDPLR1`)
 *
 * Format: `CMDPLR1.<userId>.<window>.<hmac>`
 *  - `userId`: canonical Smarter.Poker UUID (`profiles.id` / `auth.users.id`)
 *  - `window`: 5-minute epoch bucket (`Math.floor(nowMs / 300_000)`)
 *  - `hmac`:   24-char base64url HMAC-SHA256 using `deriveSessionSubkey('player-card-qr')`
 *
 * Prevents static-UUID QR forgery across World Hub `/hub/commander/profile` and
 * all Club Commander front-desk, kiosk, tournament, and dealer scan doors.
 */
import crypto from 'crypto';
import { deriveSessionSubkey } from './auth';

export const PLAYER_QR_PREFIX = 'CMDPLR1';
export const PLAYER_QR_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAC_RE = /^[A-Za-z0-9_-]{24}$/;

export function isPlayerCardQrTokenFormat(token) {
  return typeof token === 'string' && token.trim().toUpperCase().startsWith(`${PLAYER_QR_PREFIX}.`);
}

function computePlayerQrMac(subkey, userId, windowNum) {
  return crypto
    .createHmac('sha256', subkey)
    .update(`${PLAYER_QR_PREFIX}|${String(userId).toLowerCase()}|${windowNum}`)
    .digest('base64url')
    .slice(0, 24);
}

export function mintPlayerCardQrToken(userId, nowMs = Date.now()) {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!UUID_RE.test(cleanUid)) {
    throw new Error('Valid Player UUID Required To Mint Player Card QR');
  }
  const subkey = deriveSessionSubkey('player-card-qr');
  const windowNum = Math.floor(nowMs / PLAYER_QR_WINDOW_MS);
  const mac = computePlayerQrMac(subkey, cleanUid, windowNum);
  const expiresAtMs = (windowNum + 1) * PLAYER_QR_WINDOW_MS;
  return {
    qr_token: `${PLAYER_QR_PREFIX}.${cleanUid}.${windowNum}.${mac}`,
    user_id: cleanUid,
    window: windowNum,
    expires_at: new Date(expiresAtMs).toISOString(),
    ttl_seconds: Math.max(1, Math.ceil((expiresAtMs - nowMs) / 1000)),
    refresh_in_ms: Math.max(15_000, expiresAtMs - nowMs - 30_000),
  };
}

/**
 * Verifies a `CMDPLR1.<userId>.<window>.<hmac>` token.
 * Accepts current window and previous window (`maxPastWindows = 1`, +1 future skew)
 * so scans mid-rotation never spuriously fail.
 */
export function verifyPlayerCardQrToken(token, { nowMs = Date.now(), maxPastWindows = 1 } = {}) {
  if (typeof token !== 'string') {
    return { ok: false, status: 400, code: 'INVALID_PLAYER_QR', error: 'Invalid Player QR Format' };
  }
  const parts = token.trim().split('.');
  if (parts.length !== 4 || parts[0].toUpperCase() !== PLAYER_QR_PREFIX) {
    return { ok: false, status: 400, code: 'INVALID_PLAYER_QR', error: 'Invalid Player QR Format' };
  }
  const [, rawUid, rawWindow, rawMac] = parts;
  const cleanUid = String(rawUid || '').trim().toLowerCase();
  const windowNum = Number(rawWindow);
  if (!UUID_RE.test(cleanUid) || !Number.isInteger(windowNum) || windowNum <= 0 || !MAC_RE.test(rawMac)) {
    return { ok: false, status: 400, code: 'INVALID_PLAYER_QR', error: 'Malformed Player Card QR Token' };
  }

  let subkey;
  try {
    subkey = deriveSessionSubkey('player-card-qr');
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'QR_VERIFICATION_UNAVAILABLE',
      error: 'Could Not Verify Player QR Right Now',
    };
  }

  const expectedMac = computePlayerQrMac(subkey, cleanUid, windowNum);
  const a = Buffer.from(expectedMac, 'utf8');
  const b = Buffer.from(rawMac, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_PLAYER_QR_SIGNATURE',
      error: 'Invalid Or Forged Player Card QR Code',
    };
  }

  const currentWindow = Math.floor(nowMs / PLAYER_QR_WINDOW_MS);
  if (windowNum < currentWindow - maxPastWindows || windowNum > currentWindow + 1) {
    return {
      ok: false,
      status: 403,
      code: 'PLAYER_QR_EXPIRED',
      error: 'Player QR Code Expired - Ask Player To Refresh Their Card',
    };
  }

  return { ok: true, userId: cleanUid, window: windowNum };
}
