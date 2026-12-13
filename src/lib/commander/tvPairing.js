/**
 * Shared TV Discovery, Pairing & Wireless Cast Helpers (Pure / Isomorphic)
 *
 * Used by:
 * - /commander/displays/pair (fullscreen TV receiver screen)
 * - /commander/displays (staff TvPairingPanel hub)
 * - /api/displays/pair (discovery, 6-char code handshake & 1-time invite API)
 */

// Unambiguous 31-character alphabet (no 0/O, 1/I/L). 31^6 = 887,503,681 codes.
export const TV_PAIR_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const TV_PAIR_CODE_LENGTH = 6;
export const TV_PAIR_TTL_MS = 15 * 60 * 1000;
export const TV_INVITE_TTL_MS = 15 * 60 * 1000;
export const TV_DISCOVERY_ACTIVE_MS = 90 * 1000;
export const TV_CLAIM_PICKUP_TTL_MS = 2 * 60 * 1000;

export const TV_PENDING_DEVICE_TYPE = 'tv_pending';
export const TV_INVITE_DEVICE_TYPE = 'tv_invite';
export const TV_PENDING_PREFIX = 'tv-pair-';
export const TV_INVITE_PREFIX = 'tv-inv-';

const VALID_CODE_CHARS = new Set(TV_PAIR_ALPHABET.split(''));

/**
 * Normalize a staff-entered or scanned pairing code (strips whitespace and
 * hyphens, uppercases, maps common typos 0->O excluded, returns 6-char string
 * or null if invalid).
 */
export function normalizePairCode(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length !== TV_PAIR_CODE_LENGTH) return null;
  for (let i = 0; i < cleaned.length; i += 1) {
    if (!VALID_CODE_CHARS.has(cleaned[i])) return null;
  }
  return cleaned;
}

/** Format a 6-character code for across-the-room TV readability: "K7M-4P2". */
export function formatPairCode(raw) {
  const norm = normalizePairCode(raw);
  if (!norm) return String(raw || '').trim().toUpperCase();
  return `${norm.slice(0, 3)}-${norm.slice(3)}`;
}

export function pendingDeviceId(rawCode) {
  const norm = normalizePairCode(rawCode);
  return norm ? `${TV_PENDING_PREFIX}${norm}` : null;
}

export function inviteDeviceId(hashPrefix) {
  const clean = typeof hashPrefix === 'string' ? hashPrefix.trim().toLowerCase() : '';
  if (!/^[a-f0-9]{16,40}$/.test(clean)) return null;
  return `${TV_INVITE_PREFIX}${clean}`;
}

/** True when a commander_table_displays row is an internal pairing/invite beacon. */
export function isInternalPairingRow(row) {
  if (!row || typeof row !== 'object') return false;
  const dtype = String(row.device_type || '').toLowerCase();
  if (dtype === TV_PENDING_DEVICE_TYPE || dtype === TV_INVITE_DEVICE_TYPE) return true;
  const did = String(row.device_id || '');
  return did.startsWith(TV_PENDING_PREFIX) || did.startsWith(TV_INVITE_PREFIX);
}

/** Supabase Realtime broadcast channel used to wake a waiting TV immediately on claim. */
export function tvPairChannelName(rawCode) {
  const norm = normalizePairCode(rawCode);
  return norm ? `commander-tv-pair-${norm}` : '';
}

/** Human-readable TV/device label inferred from a User-Agent string. */
export function detectTvBrandFromUA(ua) {
  const s = String(ua || '');
  if (/Tizen|SMART-TV|SamsungBrowser/i.test(s)) return 'Samsung Smart TV';
  if (/Web0S|webOS|NetCast|LG Browser/i.test(s)) return 'LG webOS Smart TV';
  if (/AFT[A-Z0-9]+|Silk\/|FireTV/i.test(s)) return 'Amazon Fire TV';
  if (/CrKey|Chromecast/i.test(s)) return 'Chromecast / Google TV';
  if (/Android TV|BRAVIA|MIBOX|SHIELD|GoogleTV/i.test(s)) return 'Google TV / Android TV';
  if (/Roku/i.test(s)) return 'Roku Smart TV';
  if (/AppleTV|tvOS/i.test(s)) return 'Apple TV';
  if (/Vizio|SmartCast/i.test(s)) return 'Vizio SmartCast TV';
  if (/PlayStation|Xbox/i.test(s)) return 'Console Display';
  if (/iPad/i.test(s)) return 'iPad Display';
  if (/iPhone/i.test(s)) return 'iPhone Display';
  if (/Macintosh/i.test(s)) return 'Mac Display';
  if (/Windows/i.test(s)) return 'Windows Display';
  if (/CrOS/i.test(s)) return 'Chromebox / Chromebook';
  if (/Linux/i.test(s) && !/Android/i.test(s)) return 'Linux / HDMI Stick Display';
  if (/Android/i.test(s)) return 'Android Display';
  return 'Smart TV Browser';
}

/** Clean a client-reported screen resolution string like "1920x1080". */
export function sanitizeScreenResolution(raw) {
  if (typeof raw !== 'string') return '';
  const m = /^\s*(\d{3,5})\s*[xX×]\s*(\d{3,5})\s*$/.exec(raw);
  if (!m) return '';
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 200 || h < 200 || w > 16384 || h > 16384) {
    return '';
  }
  return `${w}x${h}`;
}

/** Clean a client-reported orientation string ("landscape" | "portrait"). */
export function sanitizePairOrientation(raw) {
  const v = String(raw || '').trim().toLowerCase();
  return v === 'portrait' ? 'portrait' : 'landscape';
}

/**
 * Inspect browser wireless casting capabilities.
 * - `presentationApi`: true in Chrome / Edge / Android Chrome (opens native
 *   Chromecast / Google TV / Cast-enabled TV / wireless display picker).
 * - `safariAirPlay`: true on Safari (macOS/iOS/iPadOS where AirPlay is handled
 *   by the OS Control Center / screen mirroring).
 */
export function detectBrowserCastSupport(win = typeof window !== 'undefined' ? window : null) {
  if (!win) {
    return { presentationApi: false, safariAirPlay: false, label: 'Unavailable' };
  }
  const presentationApi = typeof win.PresentationRequest === 'function';
  const ua = String(win.navigator?.userAgent || '');
  const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox/i.test(ua);
  const safariAirPlay = isSafari || typeof win.WebKitPlaybackTargetAvailabilityEvent !== 'undefined';
  return {
    presentationApi,
    safariAirPlay,
    label: presentationApi
      ? 'Google Cast / Wireless Display'
      : safariAirPlay
        ? 'AirPlay / Smart TV Browser'
        : 'Smart TV Browser / Code Pairing',
  };
}

/**
 * Launch the browser's native W3C Presentation API device picker (Chromecast,
 * Google TV, Android TV, Cast-enabled Smart TVs, wireless external displays)
 * targeting an authenticated one-time pairing URL.
 *
 * Returns `{ ok: true, connection }` or `{ ok: false, reason, message }`.
 */
export async function startWirelessPresentation(targetUrl, win = typeof window !== 'undefined' ? window : null) {
  if (!win || typeof win.PresentationRequest !== 'function') {
    return {
      ok: false,
      reason: 'unsupported',
      message: 'This Browser Does Not Expose Native Cast Discovery. Use Chrome Or Edge To Cast Directly, Or Open The Setup Link / Code On Any Smart TV.',
    };
  }
  if (!targetUrl || typeof targetUrl !== 'string') {
    return {
      ok: false,
      reason: 'invalid_url',
      message: 'Could Not Prepare TV Cast Link.',
    };
  }
  try {
    const request = new win.PresentationRequest([targetUrl]);
    const connection = await request.start();
    return { ok: true, connection };
  } catch (err) {
    const name = String(err?.name || '');
    if (name === 'AbortError' || name === 'NotAllowedError') {
      return {
        ok: false,
        reason: 'cancelled',
        message: 'Cast Picker Closed Before Selecting A TV.',
      };
    }
    if (name === 'NotFoundError') {
      return {
        ok: false,
        reason: 'not_found',
        message: 'No Cast-Enabled TVs Found On This Wi-Fi Network. Make Sure The TV Is On The Same Wi-Fi, Or Open The TV Setup Link On Any Smart TV Browser.',
      };
    }
    return {
      ok: false,
      reason: 'error',
      message: err?.message || 'Could Not Start Wireless Cast Session.',
    };
  }
}

const tvPairing = {
  TV_PAIR_ALPHABET,
  TV_PAIR_CODE_LENGTH,
  TV_PAIR_TTL_MS,
  TV_INVITE_TTL_MS,
  TV_DISCOVERY_ACTIVE_MS,
  TV_CLAIM_PICKUP_TTL_MS,
  TV_PENDING_DEVICE_TYPE,
  TV_INVITE_DEVICE_TYPE,
  TV_PENDING_PREFIX,
  TV_INVITE_PREFIX,
  normalizePairCode,
  formatPairCode,
  pendingDeviceId,
  inviteDeviceId,
  isInternalPairingRow,
  tvPairChannelName,
  detectTvBrandFromUA,
  sanitizeScreenResolution,
  sanitizePairOrientation,
  detectBrowserCastSupport,
  startWirelessPresentation,
};
export default tvPairing;
