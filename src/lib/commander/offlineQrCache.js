/**
 * Brief-Outage Offline Member QR Verification Cache
 *
 * Keeps a strictly club-scoped, short-lived (15-minute TTL) lookup snapshot of
 * active/retired/banned/excluded member cards so a momentary Wi-Fi or ISP drop
 * never halts front-desk check-in, while remaining 100% fail-closed:
 *   - Enforces embedded club prefix (`CMD-<other>-` -> 403 CARD_OTHER_VENUE).
 *   - Enforces rotated/replaced cards (`previous_qr_codes` -> 409 CARD_REPLACED).
 *   - Refuses banned, suspended, and self-excluded members (403).
 *   - Refuses stale snapshots older than 15 minutes (503 OFFLINE_CACHE_EXPIRED).
 */
const EMBEDDED_VENUE_RE = /^(?:CMD|STAFF)-(\d{1,10})-/i;
const MOBILE_PASS_VENUE_RE = /^CMDV2\.(\d{1,10})\./i;
const MIN_OFFLINE_QR_CACHE_TTL_MS = 60 * 1000;
const CLOCK_SKEW_TOLERANCE_MS = 5000;

function parseScanPayload(rawInput) {
  if (!rawInput || typeof rawInput !== 'string') return '';
  let val = rawInput.replace(/[\x00-\x1F\x7F]+/g, '').trim();
  if (!val) return '';
  const checkInMatch = val.match(/\/check-in\/([^/?#]+)/i);
  if (checkInMatch && checkInMatch[1]) {
    try { return decodeURIComponent(checkInMatch[1]).trim(); } catch { return checkInMatch[1].trim(); }
  }
  try {
    if (/^https?:\/\//i.test(val)) {
      const u = new URL(val);
      const qCode = u.searchParams.get('code') || u.searchParams.get('qr_code') || u.searchParams.get('member_number');
      if (qCode) return qCode.trim();
    }
  } catch { /* fall through */ }
  return val;
}

function assertCardMatchesVenue(token, venueId) {
  const trimmed = String(token || '').trim();
  const match = EMBEDDED_VENUE_RE.exec(trimmed) || MOBILE_PASS_VENUE_RE.exec(trimmed);
  const cardVenue = match ? match[1] : null;
  if (cardVenue && venueId !== null && venueId !== undefined && cardVenue !== String(venueId)) {
    return {
      status: 403,
      code: 'CARD_OTHER_VENUE',
      error: 'This Card Belongs To A Different Club',
    };
  }
  return null;
}

export const OFFLINE_QR_CACHE_TTL_MS = 15 * 60 * 1000;
const STORAGE_PREFIX = 'commander_offline_qr_cache_v1_';
const memoryCache = new Map();

function cacheKey(venueId) {
  return `${STORAGE_PREFIX}${String(venueId ?? '').trim()}`;
}

export function clearOfflineQrCache(venueId) {
  const key = cacheKey(venueId);
  memoryCache.delete(key);
  if (typeof window !== 'undefined' && window.localStorage) {
    try { window.localStorage.removeItem(key); } catch { /* ignore */ }
  }
}

export function clearAllOfflineQrCaches() {
  memoryCache.clear();
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const keysToRemove = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith(STORAGE_PREFIX)) keysToRemove.push(k);
      }
      for (const k of keysToRemove) window.localStorage.removeItem(k);
    } catch { /* ignore */ }
  }
}

function clampTtlMs(rawTtl) {
  const n = Number(rawTtl);
  if (!Number.isFinite(n) || n <= 0) return OFFLINE_QR_CACHE_TTL_MS;
  return Math.max(MIN_OFFLINE_QR_CACHE_TTL_MS, Math.min(OFFLINE_QR_CACHE_TTL_MS, n));
}

export function saveOfflineQrSnapshot(venueId, snapshot) {
  if (!venueId || !snapshot || !Array.isArray(snapshot.entries)) return null;
  const payload = {
    venue_id: String(venueId),
    generated_at: snapshot.generated_at || new Date().toISOString(),
    cached_at_ms: Date.now(),
    ttl_ms: clampTtlMs(snapshot.ttl_ms),
    entries: snapshot.entries,
  };
  const key = cacheKey(venueId);
  memoryCache.set(key, payload);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(key, JSON.stringify(payload));
    } catch { /* ignore quota errors — memory cache still works */ }
  }
  return payload;
}

export function readOfflineQrSnapshot(venueId) {
  if (!venueId) return null;
  const key = cacheKey(venueId);
  const mem = memoryCache.get(key);
  if (mem) return mem;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.entries) && String(parsed.venue_id) === String(venueId)) {
        memoryCache.set(key, parsed);
        return parsed;
      }
    } catch { /* ignore corrupted storage */ }
  }
  return null;
}

export async function syncOfflineQrCache(venueId, fetchFn) {
  if (!venueId) return { ok: false, error: 'Venue ID Required' };
  const runner = typeof fetchFn === 'function' ? fetchFn : (typeof fetch === 'function' ? fetch : null);
  if (!runner) return { ok: false, error: 'Fetch Unavailable' };
  try {
    const res = await runner(`/api/commander/members/offline-cache?venue_id=${encodeURIComponent(venueId)}`);
    if (!res?.ok) return { ok: false, status: res?.status || 0 };
    const json = await res.json().catch(() => null);
    if (!json?.success || !Array.isArray(json?.data?.entries)) {
      return { ok: false, error: json?.error || 'Invalid Offline Snapshot' };
    }
    const saved = saveOfflineQrSnapshot(venueId, json.data);
    return { ok: true, count: saved?.entries?.length || 0, generated_at: saved?.generated_at };
  } catch (err) {
    return { ok: false, error: err?.message || 'Offline Cache Sync Failed' };
  }
}

export function lookupOfflineQr(venueId, rawInput, { nowMs = Date.now() } = {}) {
  const token = parseScanPayload(rawInput);
  if (!token) {
    return { ok: false, status: 400, code: 'QR_REQUIRED', error: 'QR Code Is Required', offline: true };
  }
  if (!venueId) {
    return { ok: false, status: 400, code: 'VENUE_REQUIRED', error: 'Venue ID Is Required', offline: true };
  }

  // Always enforce embedded club prefix even while offline
  const prefixErr = assertCardMatchesVenue(token, venueId);
  if (prefixErr) {
    return { ok: false, ...prefixErr, offline: true };
  }

  // Rotating HMAC mobile passes require server verification (cannot verify HMAC offline)
  if (/^CMDV2\./i.test(token)) {
    return {
      ok: false,
      status: 503,
      code: 'OFFLINE_MOBILE_PASS_REQUIRES_NETWORK',
      error: 'Rotating Mobile Pass Requires Network Connection - Scan Physical Card While Offline',
      offline: true,
    };
  }

  const snap = readOfflineQrSnapshot(venueId);
  if (!snap || !Array.isArray(snap.entries)) {
    return {
      ok: false,
      status: 503,
      code: 'OFFLINE_CACHE_UNAVAILABLE',
      error: 'Network Offline And No Fresh Local Card Cache Available',
      offline: true,
    };
  }

  const ageMs = nowMs - (Number(snap.cached_at_ms) || Date.parse(snap.generated_at || '') || 0);
  const maxTtl = clampTtlMs(snap.ttl_ms);
  if (!Number.isFinite(ageMs) || ageMs < -CLOCK_SKEW_TOLERANCE_MS || ageMs > maxTtl) {
    return {
      ok: false,
      status: 503,
      code: 'OFFLINE_CACHE_EXPIRED',
      error: 'Offline Card Cache Expired (>15m) - Reconnect To Verify Safely',
      offline: true,
    };
  }

  const lower = token.toLowerCase();
  const match = snap.entries.find((e) => {
    if (String(e.venue_id) !== String(venueId)) return false;
    return (
      (e.qr_code && String(e.qr_code).toLowerCase() === lower) ||
      (e.member_number && String(e.member_number).toLowerCase() === lower)
    );
  });

  if (!match) {
    const retired = snap.entries.find((e) => {
      if (String(e.venue_id) !== String(venueId)) return false;
      const prev = Array.isArray(e.previous_qr_codes) ? e.previous_qr_codes : [];
      return prev.some((code) => String(code || '').toLowerCase() === lower);
    });
    if (retired) {
      const ver = Number(retired.card_version) || 2;
      return {
        ok: false,
        status: 409,
        code: 'CARD_REPLACED',
        card_version: ver,
        error: `This Card Was Replaced (V${ver} Issued) - Ask Player For Their New Card`,
        offline: true,
      };
    }
    return { ok: false, status: 404, code: 'NOT_FOUND', error: 'Member Not Found In Offline Cache', offline: true };
  }

  if (match.is_payment_required) {
    return { ok: false, status: 403, code: 'MEMBERSHIP_PAYMENT_REQUIRED', error: 'Please Pay For Your Membership At The Desk Before Playing', offline: true, member: match };
  }
  if (match.is_banned || match.membership_status === 'banned') {
    return { ok: false, status: 403, code: 'MEMBER_BANNED', error: 'Member Is Banned From This Venue', offline: true, member: match };
  }
  if (match.is_suspended || match.membership_status === 'suspended') {
    return { ok: false, status: 403, code: 'MEMBER_SUSPENDED', error: 'Member Account Is Suspended', offline: true, member: match };
  }
  if (match.is_self_excluded) {
    return { ok: false, status: 403, code: 'SELF_EXCLUDED', error: 'Member Is Currently Self-Excluded', offline: true, member: match };
  }

  return {
    ok: true,
    offline: true,
    cached_at: snap.generated_at,
    member: match,
  };
}
