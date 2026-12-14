/**
 * Tablet-only subset of deviceCredentialClient.js so pages/commander/tablet/[tableNumber].js
 * does not pull TV display credential/renewal logic into its First-Load JS bundle.
 */

export const DEVICE_CREDENTIAL_HEADER = 'x-device-credential';
const STORAGE_KEY = 'commander_device_credentials_v1';
// Invalidate even a first-time request, when no stored token exists to clear.
const pendingPairings = new Map();

export function slot(venueId, tableNumber) {
  if (venueId === undefined || venueId === null || venueId === '') return '';
  return `${venueId}:${tableNumber === undefined || tableNumber === null || tableNumber === '' ? 'room' : tableNumber}`;
}

export function readAll() {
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
  pendingPairings.delete(key);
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
  pendingPairings.delete(key);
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
    if (getDeviceCredential(venueId, tableNumber) === credential[DEVICE_CREDENTIAL_HEADER]) {
      clearDeviceCredential(venueId, tableNumber);
    }
    return send(url, { ...init, headers: { ...(init.headers || {}), ...deviceCredentialHeaders(venueId, tableNumber) } });
  };
}

export { writeAll };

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
  if (venueId !== undefined && venueId !== null && venueId !== '' && String(sessionVenue) !== String(venueId)) return false;
  const targetTable = kind === 'tablet' ? tableNumber : null;
  const target = slot(sessionVenue, targetTable);
  if (!target) return false;
  const previous = readAll()[target]?.token;
  const attempt = Symbol();
  pendingPairings.set(target, attempt);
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
    if (key !== target || pendingPairings.get(target) !== attempt || readAll()[target]?.token !== previous) return false;
    return storeDeviceCredential(sessionVenue, data.token, data.expires_at, targetTable);
  } catch {
    return false;
  } finally {
    if (pendingPairings.get(target) === attempt) pendingPairings.delete(target);
  }
}
