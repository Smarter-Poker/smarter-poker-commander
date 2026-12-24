/**
 * Browser side of the floor device credential (2026-12-08).
 *
 * A table tablet keeps the credential a staff member paired it with in
 * localStorage, one per room and table, and sends it on every poll as
 * `x-device-credential`. See src/lib/commander/deviceCredential.js (server).
 *
 * Pairing needs a signed staff session exactly once: either the browser is
 * already signed in to Commander, or a staff member enters a PIN on the tablet
 * (verify-pin answers with a signed session, which is used for this one call
 * and not kept).
 */
import { getStaffSession } from './clientAuth';
import {
  DEVICE_CREDENTIAL_HEADER,
  slot,
  readAll,
  writeAll,
  getDeviceCredential,
  clearDeviceCredential,
  storeDeviceCredential,
  deviceCredentialHeaders,
  isDeviceCredentialRefusal,
  deviceCredentialFetch,
  pairDevice,
} from './tabletCredentialClient';

export {
  DEVICE_CREDENTIAL_HEADER,
  getDeviceCredential,
  clearDeviceCredential,
  storeDeviceCredential,
  deviceCredentialHeaders,
  isDeviceCredentialRefusal,
  deviceCredentialFetch,
  pairDevice,
};

const TV_STORAGE_KEY = 'commander_tv_credential_v1';
export const TV_CREDENTIAL_REVOKED_EVENT = 'commander:tv-credential-revoked';
export const TV_CREDENTIAL_STORED_EVENT = 'commander:tv-credential-stored';
/** This TV's board was refused and nothing saved can recover it: it needs its pairing code. */
export const TV_NEEDS_PAIRING_EVENT = 'commander:tv-needs-pairing';
export const TV_RENEWAL_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** True when a route is a room TV display screen (not the staff displays hub). */
export function isTvDisplayPathname(pathname) {
  if (typeof pathname !== 'string' || !pathname) return false;
  const clean = pathname.split('?')[0].replace(/\/+$/, '');
  if (clean.startsWith('/commander/displays/')) return true;
  if (/^\/commander\/tournaments\/[^/]+\/(clock-display|seating-display|structure-display)$/.test(clean)) {
    return true;
  }
  return false;
}

function readTvStore() {
  if (typeof window === 'undefined') return { active: null, byId: {} };
  try {
    const parsed = JSON.parse(window.localStorage.getItem(TV_STORAGE_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { active: null, byId: {} };
    return {
      active: typeof parsed.active === 'string' ? parsed.active : null,
      byId: parsed.byId && typeof parsed.byId === 'object' && !Array.isArray(parsed.byId) ? parsed.byId : {},
    };
  } catch {
    return { active: null, byId: {} };
  }
}

function writeTvStore(store) {
  if (typeof window === 'undefined') return;
  try { window.localStorage.setItem(TV_STORAGE_KEY, JSON.stringify(store)); } catch { /* storage full or blocked */ }
}

/** Store a signed TV display credential in browser localStorage. */
export function setTvCredential({ token, device_id, venue_id, device_name = '', expires_at = null, source = 'tv_pair' }) {
  if (typeof token !== 'string' || !token.trim() || !device_id) return false;
  const cleanId = String(device_id).trim();
  const cleanVenue = venue_id !== undefined && venue_id !== null ? String(venue_id) : '';
  const store = readTvStore();
  store.byId[cleanId] = {
    token: token.trim(),
    source: source === 'tv_short' ? 'tv_short' : 'tv_pair',
    device_id: cleanId,
    venue_id: cleanVenue,
    device_name: typeof device_name === 'string' ? device_name.trim() : '',
    expires_at: expires_at || null,
    stored_at: new Date().toISOString(),
  };
  store.active = cleanId;
  writeTvStore(store);
  // Clear any older room-scoped `/tv` kiosk credential for this venue on
  // dedicated `/commander/displays/pair` (`tv_pair`) pairings so a stale legacy
  // token can never shadow the newly stored TV token (while keeping `tv_short`
  // renewal compatibility intact).
  if (cleanVenue && source !== 'tv_short') {
    clearDeviceCredential(cleanVenue, null);
  }
  const kept = getTvCredential(cleanId)?.token === token.trim();
  if (kept) {
    try { window.dispatchEvent(new CustomEvent(TV_CREDENTIAL_STORED_EVENT, { detail: { device_id: cleanId } })); } catch { /* CustomEvent unavailable */ }
  }
  return kept;
}

/** Read the stored TV display credential (for `deviceId` or the active TV). */
export function getTvCredential(deviceId = null) {
  const store = readTvStore();
  const targetId = typeof deviceId === 'string' && deviceId.trim() ? deviceId.trim() : store.active;
  if (!targetId) return null;
  const entry = store.byId[targetId];
  if (!entry || typeof entry.token !== 'string' || !entry.token) return null;
  if (entry.expires_at && new Date(entry.expires_at).getTime() <= Date.now()) return null;
  if (entry.source === 'tv_pair' || entry.source === 'tv_short') return entry;
  let source = 'tv_pair';
  // Phase A copied /tv tokens into the canonical store without their origin.
  // Recover only an exact surviving legacy identity; never guess from TV type.
  if (entry.source == null) {
    try {
      const saved = JSON.parse(window.localStorage.getItem('commander_paired_tv_v1') || 'null');
      const roomKey = slot(entry.venue_id, null);
      if (roomKey && entry.device_id === targetId && saved?.device_id === targetId
        && String(saved.venue_id) === String(entry.venue_id) && readAll()[roomKey]?.token === entry.token) source = 'tv_short';
    } catch { /* malformed legacy storage does not change canonical origin */ }
  }
  return { ...entry, source };
}


/** TV reads use the canonical per-device entry before the legacy room slot. */
export function tvCredentialHeaders(deviceId, venueId) {
  const current = getTvCredential(deviceId);
  const token = current && String(current.venue_id) === String(venueId) ? current.token : getDeviceCredential(venueId, null);
  return token ? { [DEVICE_CREDENTIAL_HEADER]: token } : {};
}

/** Synchronous compare-and-swap: an old response cannot replace a newer pairing. */
export function acceptTvCredentialRenewal(deviceId, venueId, expectedToken, renewal) {
  if (!expectedToken || !renewal?.token || renewal.device_id !== deviceId || String(renewal.venue_id) !== String(venueId)) return false;
  const expiry = Date.parse(renewal.expires_at);
  if (!Number.isFinite(expiry) || expiry <= Date.now()) return false;
  const active = getTvCredential(null);
  if (active && active.device_id !== deviceId) return false;
  const current = getTvCredential(deviceId);
  if (current ? current.token !== expectedToken || String(current.venue_id) !== String(venueId)
    : getDeviceCredential(venueId, null) !== expectedToken) return false;
  if (!setTvCredential({ ...current, ...renewal, source: current ? (current.source || 'tv_pair') : 'tv_short' })) return false;
  if (getDeviceCredential(venueId, null) === expectedToken) storeDeviceCredential(venueId, renewal.token, renewal.expires_at);
  return true;
}

/** Refusals affect only the exact credential attached to the refused request. */
export function clearTvCredentialIfCurrent(deviceId, venueId, expectedToken) {
  if (!expectedToken) return false;
  const active = getTvCredential(null);
  if (active && active.device_id !== deviceId) return false;
  const current = getTvCredential(deviceId);
  if (current ? current.token !== expectedToken || String(current.venue_id) !== String(venueId)
    : getDeviceCredential(venueId, null) !== expectedToken) return false;
  clearAllTvCredentials(deviceId, venueId);
  return true;
}

/** Clear a stored TV credential (one device or all when `deviceId` is omitted). */
export function clearTvCredential(deviceId = null) {
  const store = readTvStore();
  if (typeof deviceId === 'string' && deviceId.trim()) {
    const cleanId = deviceId.trim();
    delete store.byId[cleanId];
    if (store.active === cleanId) {
      const remaining = Object.keys(store.byId);
      store.active = remaining[0] || null;
    }
    writeTvStore(store);
    return;
  }
  writeTvStore({ active: null, byId: {} });
}

/**
 * Clear ALL local TV pairing storage (both `commander_tv_credential_v1` and
 * `/tv`'s `commander_paired_tv_v1` + room-scoped `commander_device_credentials_v1`)
 * so an unpaired/revoked wall TV never retains stale tokens across storage keys.
 */
export function clearAllTvCredentials(deviceId = null, venueId = null) {
  const existingTv = getTvCredential(deviceId) || getTvCredential(null);
  clearTvCredential(deviceId);
  if (typeof window === 'undefined') return;
  let resolvedVenue = venueId || existingTv?.venue_id || null;
  try {
    const rawPaired = window.localStorage.getItem('commander_paired_tv_v1');
    const saved = rawPaired ? JSON.parse(rawPaired) : null;
    if (!resolvedVenue && saved?.venue_id) resolvedVenue = saved.venue_id;
    if (!deviceId || !saved?.device_id || saved.device_id === deviceId) {
      window.localStorage.removeItem('commander_paired_tv_v1');
    }
  } catch { /* ignore */ }
  if (resolvedVenue) {
    clearDeviceCredential(resolvedVenue, null);
  }
}

/** Headers for a paired TV request, or `{}` when unpaired. */
export function getTvCredentialHeaders(deviceId = null) {
  const entry = getTvCredential(deviceId);
  return entry?.token ? { [DEVICE_CREDENTIAL_HEADER]: entry.token } : {};
}

/**
 * True when a stored TV credential's `expires_at` is still valid but falls
 * within the proactive renewal window (default 30 days before expiry).
 */
export function shouldRenewTvCredential(expiresAt, now = Date.now(), windowMs = TV_RENEWAL_WINDOW_MS) {
  if (!expiresAt) return false;
  const expMs = typeof expiresAt === 'number' ? expiresAt : Date.parse(String(expiresAt));
  if (!Number.isFinite(expMs) || expMs <= now) return false;
  return expMs - now <= windowMs;
}

/** Compatibility for already-loaded clients; automatic renewal is heartbeat-owned. */
export async function renewStoredTvCredential({ deviceId = null, venueId = null, now = Date.now(), windowMs = TV_RENEWAL_WINDOW_MS, fetchImpl = null } = {}) {
  if (typeof window === 'undefined') return { renewed: false };
  const send = typeof fetchImpl === 'function' ? fetchImpl : (...args) => fetch(...args);
  const tvEntry = getTvCredential(deviceId) || getTvCredential(null);
  let targetId = deviceId || tvEntry?.device_id;
  let targetVenue = venueId || tvEntry?.venue_id;
  if (!targetId || !targetVenue) {
    try {
      const saved = JSON.parse(window.localStorage.getItem('commander_paired_tv_v1') || 'null');
      targetId ||= saved?.device_id;
      targetVenue ||= saved?.venue_id;
    } catch { /* malformed legacy storage */ }
  }
  const entry = tvEntry || readAll()[slot(targetVenue, null)];
  if (!targetId || !targetVenue || !entry?.token || !shouldRenewTvCredential(entry.expires_at, now, windowMs)) return { renewed: false };
  try {
    const response = await send('/api/commander/displays/renew-credential', { method: 'POST', headers: { 'Content-Type': 'application/json', [DEVICE_CREDENTIAL_HEADER]: entry.token }, body: JSON.stringify({ device_id: targetId }) });
    if (!response?.ok) return { renewed: false, status: response?.status || 0 };
    const json = await response.json().catch(() => null);
    const data = json?.data;
    if (!json?.success || !data?.device_credential || data.renewed === false) return { renewed: false };
    const accepted = acceptTvCredentialRenewal(targetId, targetVenue, entry.token, { token: data.device_credential, device_id: data.device_id, venue_id: data.venue_id, expires_at: data.expires_at });
    return accepted ? { renewed: true, kind: tvEntry ? 'tv' : 'kiosk', expires_at: data.expires_at } : { renewed: false, reason: 'credential_replaced' };
  } catch { return { renewed: false }; }
}

let reconnectInFlight = null;
let reconnectRefusedAt = 0;
const RECONNECT_REFUSAL_BACKOFF_MS = 60 * 1000;

/**
 * Recover a paired TV whose stored credential is gone or no longer accepted.
 * The server keeps a reconnect key in this browser's cookie jar (tvReconnect.js);
 * presenting it returns a fresh credential for the same registered display.
 * Resolves { ok: true, display } or { ok: false, refused } (refused: the server
 * answered that this browser holds no usable pairing, as opposed to a blip).
 */
export function reconnectTvCredential({ deviceId = null, fetchImpl = null, force = false } = {}) {
  if (typeof window === 'undefined') return Promise.resolve({ ok: false, refused: false });
  if (reconnectInFlight) return reconnectInFlight;
  if (!force && reconnectRefusedAt && Date.now() - reconnectRefusedAt < RECONNECT_REFUSAL_BACKOFF_MS) {
    return Promise.resolve({ ok: false, refused: true });
  }
  const send = typeof fetchImpl === 'function' ? fetchImpl : (...args) => fetch(...args);
  reconnectInFlight = (async () => {
    try {
      const response = await send('/api/commander/displays/reconnect', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(deviceId ? { device_id: String(deviceId) } : {}),
      });
      const json = await response.json().catch(() => null);
      const data = json?.data;
      if (response.ok && json?.success && data?.device_credential && data.device_id) {
        const stored = setTvCredential({
          token: data.device_credential,
          device_id: data.device_id,
          venue_id: data.venue_id,
          device_name: data.device_name || '',
          expires_at: data.expires_at || null,
          source: 'tv_pair',
        });
        if (!stored) return { ok: false, refused: false };
        reconnectRefusedAt = 0;
        return { ok: true, display: data };
      }
      const refused = response.status === 401 || response.status === 404;
      if (refused) reconnectRefusedAt = Date.now();
      return { ok: false, refused };
    } catch {
      return { ok: false, refused: false };
    } finally {
      reconnectInFlight = null;
    }
  })();
  return reconnectInFlight;
}

function hasDeviceCredentialHeader(headers) {
  if (!headers) return false;
  if (typeof Headers !== 'undefined' && headers instanceof Headers) return headers.has(DEVICE_CREDENTIAL_HEADER);
  if (Array.isArray(headers)) {
    return headers.some((e) => Array.isArray(e) && String(e[0] || '').toLowerCase() === DEVICE_CREDENTIAL_HEADER);
  }
  if (typeof headers === 'object') {
    return Object.keys(headers).some((k) => k.toLowerCase() === DEVICE_CREDENTIAL_HEADER && headers[k]);
  }
  return false;
}

function withDeviceCredentialHeader(headers, value) {
  if (!headers) return { [DEVICE_CREDENTIAL_HEADER]: value };
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    const next = new Headers(headers);
    next.set(DEVICE_CREDENTIAL_HEADER, value);
    return next;
  }
  return Array.isArray(headers)
    ? [...headers, [DEVICE_CREDENTIAL_HEADER, value]]
    : { ...headers, [DEVICE_CREDENTIAL_HEADER]: value };
}

/**
 * True on a wall TV receiver, never a staff desktop or phone. Room TVs run on a
 * Fire Stick, in the Commander TV app or in the Silk browser. Silk in its
 * desktop mode reports no Fire TV model, so Silk itself is the marker.
 */
export function isTvReceiver() {
  if (typeof window === 'undefined') return false;
  try {
    const ua = window.navigator?.userAgent || '';
    return Boolean(window.__COMMANDER_NATIVE_TV_KIOSK__) || /CommanderTvKiosk\//i.test(ua) || /\bSilk\//i.test(ua) || /\bAFT[A-Z0-9]+\b/i.test(ua);
  } catch {
    return false;
  }
}

/** True while the board on screen is loading its data, whatever one refused request says. */
function boardIsWorking() {
  const good = Number(window.__commanderTvFeedHealth?.last_good_at) || 0;
  return good > 0 && Date.now() - good < 60 * 1000;
}

let receiverUnauthorizedSince = 0;
let receiverRecoveryBusy = false;
const RECEIVER_PAIRING_AFTER_MS = 10 * 1000;

/**
 * The TV pairing screen. `/tv` alone exists only on the Commander origin; this
 * path answers on both it and the World Hub proxy (smarter.poker).
 */
export function tvPairingUrl({ lost = false, deviceId = null } = {}) {
  if (!lost) return '/commander/tv';
  return deviceId ? `/commander/tv?lost=1&device_id=${encodeURIComponent(deviceId)}` : '/commander/tv?lost=1';
}

/**
 * A wall TV whose screen is being refused and that holds no credential: recover
 * the saved pairing and reopen its assigned screen, or, when there is nothing to
 * recover, show the TV's own pairing code instead of an error nobody can act on.
 * Staff browsers, previews and framed boards are left alone.
 */
function recoverUnpairedReceiver() {
  if (typeof window === 'undefined' || receiverRecoveryBusy || !isTvReceiver() || boardIsWorking()) return;
  let framed = true;
  try { framed = window.self !== window.top; } catch { framed = true; }
  const path = window.location?.pathname || '';
  const search = window.location?.search || '';
  if (framed || /[?&]preview=1\b/.test(search) || path.startsWith('/commander/displays/pair')) return;
  if (!receiverUnauthorizedSince) receiverUnauthorizedSince = Date.now();
  receiverRecoveryBusy = true;
  let deviceId = null;
  try { deviceId = new URLSearchParams(search).get('device_id'); } catch { deviceId = null; }
  reconnectTvCredential({ deviceId: deviceId || null })
    .then((recovered) => {
      if (recovered.ok) {
        receiverUnauthorizedSince = 0;
        window.location.replace(tvPairingUrl());
      } else if (recovered.refused && !boardIsWorking()) {
        try { window.dispatchEvent(new CustomEvent(TV_NEEDS_PAIRING_EVENT)); } catch { /* CustomEvent unavailable */ }
        // The server answered that nothing is saved for this TV. Show its code after a short
        // pause instead of waiting for the board's next poll.
        const wait = Math.max(0, RECEIVER_PAIRING_AFTER_MS - (Date.now() - receiverUnauthorizedSince));
        setTimeout(() => {
          if (!boardIsWorking() && !getTvCredential(deviceId) && !getTvCredential(null)) window.location.replace(tvPairingUrl({ lost: true, deviceId }));
        }, wait);
      }
    })
    .catch(() => {})
    .finally(() => { receiverRecoveryBusy = false; });
}

/**
 * Lazy-loaded by commanderFetch ONLY on TV display routes. When no staff
 * session exists, attaches the stored TV device credential and clears it if revoked.
 */
export async function fetchWithTvCredential(url, opts, send) {
  if (typeof window === 'undefined' || !isTvDisplayPathname(window.location?.pathname || '')) {
    return send(url, opts);
  }
  // A staff session left on a wall TV outlives nothing: once the server refuses
  // it, this screen is a TV with no usable sign-in, not a staff browser.
  if (getStaffSession() && !isTvReceiver()) {
    return send(url, opts);
  }
  let effectiveOpts = opts || {};
  let attachedToken = '';
  let attachedDeviceId = '';
  let attachedRoomVenueId = '';
  let attachedSource = 'tv_short';

  if (!hasDeviceCredentialHeader(effectiveOpts.headers)) {
    let queryDeviceId = null;
    let queryVenueId = null;
    try {
      const sp = new URLSearchParams(window.location?.search || '');
      queryDeviceId = sp.get('device_id');
      queryVenueId = sp.get('venue_id') || sp.get('venue');
    } catch { queryDeviceId = null; }
    const tvCred = getTvCredential(queryDeviceId) || getTvCredential(null);
    if (tvCred && tvCred.token) {
      attachedToken = tvCred.token;
      attachedDeviceId = tvCred.device_id || '';
      attachedRoomVenueId = tvCred.venue_id || '';
      attachedSource = tvCred.source === 'tv_short' ? 'tv_short' : 'tv_pair';
      effectiveOpts = { ...effectiveOpts, headers: withDeviceCredentialHeader(effectiveOpts.headers, tvCred.token) };
    } else {
      // Fallback for Fire TVs paired via zero-typing /tv (stored as room-scoped kiosk credential).
      let fallbackVenue = queryVenueId;
      let fallbackDeviceId = queryDeviceId || '';
      try {
        const saved = JSON.parse(window.localStorage.getItem('commander_paired_tv_v1') || 'null');
        if (!fallbackVenue && saved && saved.venue_id) fallbackVenue = String(saved.venue_id);
        if (!fallbackDeviceId && saved && saved.device_id) fallbackDeviceId = String(saved.device_id);
      } catch { /* ignore */ }
      const roomToken = fallbackVenue ? getDeviceCredential(fallbackVenue, null) : '';
      if (roomToken) {
        attachedToken = roomToken;
        attachedDeviceId = fallbackDeviceId;
        attachedRoomVenueId = String(fallbackVenue);
        effectiveOpts = { ...effectiveOpts, headers: withDeviceCredentialHeader(effectiveOpts.headers, roomToken) };
      }
    }
  }

  const response = await send(url, effectiveOpts);

  if (attachedToken && response.status === 401 && typeof window !== 'undefined') {
    const body = await response.clone().json().catch(() => null);
    if (isDeviceCredentialRefusal(response.status, body)) {
      const venueId = attachedRoomVenueId;
      if (clearTvCredentialIfCurrent(attachedDeviceId, venueId, attachedToken)) {
        // The saved pairing may still stand: recover it before announcing a revocation.
        const recovered = await reconnectTvCredential({ deviceId: attachedDeviceId || null, force: true });
        if (recovered.ok) return response;
        try {
          window.dispatchEvent(new CustomEvent(TV_CREDENTIAL_REVOKED_EVENT, {
            detail: { device_id: attachedDeviceId, venue_id: venueId, source: attachedSource, code: body?.error?.code || 'DEVICE_CREDENTIAL_REVOKED' },
          }));
        } catch { /* CustomEvent unavailable */ }
      }
    }
  }
  if (!attachedToken && response.status === 401) recoverUnpairedReceiver();
  return response;
}
