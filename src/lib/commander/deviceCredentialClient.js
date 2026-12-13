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

export const DEVICE_CREDENTIAL_HEADER = 'x-device-credential';
const STORAGE_KEY = 'commander_device_credentials_v1';
const TV_STORAGE_KEY = 'commander_tv_credential_v1';
export const TV_CREDENTIAL_REVOKED_EVENT = 'commander:tv-credential-revoked';
export const TV_RENEWAL_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

function slot(venueId, tableNumber) {
  if (venueId === undefined || venueId === null || venueId === '') return '';
  return `${venueId}:${tableNumber === undefined || tableNumber === null || tableNumber === '' ? 'room' : tableNumber}`;
}

function readAll() {
  if (typeof window === 'undefined') return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeAll(all) {
  if (typeof window === 'undefined') return;
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(all)); } catch { /* storage full or blocked */ }
}

export function getDeviceCredential(venueId, tableNumber) {
  const key = slot(venueId, tableNumber);
  if (!key) return '';
  const entry = readAll()[key];
  if (!entry || typeof entry.token !== 'string') return '';
  if (entry.expires_at && new Date(entry.expires_at).getTime() <= Date.now()) return '';
  return entry.token;
}

export function clearDeviceCredential(venueId, tableNumber) {
  const key = slot(venueId, tableNumber);
  if (!key) return;
  const all = readAll();
  if (key in all) {
    delete all[key];
    writeAll(all);
  }
}

/** Store a freshly minted floor device credential (e.g. from /tv code pairing). */
export function storeDeviceCredential(venueId, token, expiresAt = null, tableNumber = null) {
  const key = slot(venueId, tableNumber);
  if (!key || typeof token !== 'string' || !token.trim()) return false;
  const all = readAll();
  all[key] = { token: token.trim(), expires_at: expiresAt || null };
  writeAll(all);
  return getDeviceCredential(venueId, tableNumber) === token.trim();
}

/** Headers for a tablet poll: the device credential when this tablet is paired, else nothing. */
export function deviceCredentialHeaders(venueId, tableNumber) {
  const token = getDeviceCredential(venueId, tableNumber);
  return token ? { [DEVICE_CREDENTIAL_HEADER]: token } : {};
}

/** True when a response says the presented device credential was refused. */
export function isDeviceCredentialRefusal(status, json) {
  const code = json && json.error && typeof json.error === 'object' ? json.error.code : '';
  return status === 401 && (code === 'DEVICE_CREDENTIAL_INVALID' || code === 'DEVICE_CREDENTIAL_REVOKED');
}

/**
 * A fetch for a table tablet's reads and writes: sends the
 * device credential when this tablet is paired. When the room has unpaired
 * the tablet since, the stored credential is dropped and the request is sent
 * once more without it, as an unpaired tablet (2026-12-10).
 */
export function deviceCredentialFetch(venueId, tableNumber, fetchImpl) {
  const send = typeof fetchImpl === 'function' ? fetchImpl : (...args) => fetch(...args);
  return async (url, init = {}) => {
    const credential = deviceCredentialHeaders(venueId, tableNumber);
    if (!credential[DEVICE_CREDENTIAL_HEADER]) return send(url, init);
    const res = await send(url, { ...init, headers: { ...(init.headers || {}), ...credential } });
    if (res.status !== 401) return res;
    const json = await res.clone().json().catch(() => null);
    if (!isDeviceCredentialRefusal(res.status, json)) return res;
    // Pairing can finish while an older poll or service request is in flight.
    // Only discard the credential actually refused, then pick up any replacement.
    if (getDeviceCredential(venueId, tableNumber) === credential[DEVICE_CREDENTIAL_HEADER]) {
      clearDeviceCredential(venueId, tableNumber);
    }
    return send(url, { ...init, headers: { ...(init.headers || {}), ...deviceCredentialHeaders(venueId, tableNumber) } });
  };
}
/**
 * Pair this tablet with its room and table.
 * `staffSession` is the signed session (the JSON string from localStorage, or
 * the object verify-pin returned). Resolves true when a credential was stored.
 */
export async function pairDevice({ venueId, tableNumber, staffSession, bearer, kind = 'tablet' }) {
  if (!staffSession || typeof fetch !== 'function') return false;
  const header = typeof staffSession === 'string' ? staffSession : JSON.stringify(staffSession);
  let sessionVenue = null;
  try { sessionVenue = JSON.parse(header).venue_id; } catch { return false; }
  // A session for another room cannot pair this room's tablet; the server
  // would mint a credential for the session's room, which this page must not store.
  if (venueId !== undefined && venueId !== null && venueId !== '' && String(sessionVenue) !== String(venueId)) return false;
  try {
    const headers = { 'Content-Type': 'application/json', 'x-staff-session': header };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const res = await fetch('/api/commander/dealer/device-token', {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind, table_number: tableNumber }),
    });
    const json = await res.json().catch(() => ({}));
    const data = json && json.data;
    if (!res.ok || !json.success || !data || typeof data.token !== 'string') return false;
    const key = slot(data.venue_id, kind === 'tablet' ? data.table_number : null);
    if (!key) return false;
    const all = readAll();
    all[key] = { token: data.token, expires_at: data.expires_at || null };
    writeAll(all);
    return getDeviceCredential(data.venue_id, kind === 'tablet' ? data.table_number : null) === data.token;
  } catch {
    return false;
  }
}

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
  return getTvCredential(cleanId)?.token === token.trim();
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
 * Lazy-loaded by commanderFetch ONLY on TV display routes. When no staff
 * session exists, attaches the stored TV device credential and clears it if revoked.
 */
export async function fetchWithTvCredential(url, opts, send) {
  if (typeof window === 'undefined' || !isTvDisplayPathname(window.location?.pathname || '') || getStaffSession()) {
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
        try {
          window.dispatchEvent(new CustomEvent(TV_CREDENTIAL_REVOKED_EVENT, {
            detail: { device_id: attachedDeviceId, venue_id: venueId, source: attachedSource, code: body?.error?.code || 'DEVICE_CREDENTIAL_REVOKED' },
          }));
        } catch { /* CustomEvent unavailable */ }
      }
    }
  }
  return response;
}
