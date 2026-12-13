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
export const DEVICE_CREDENTIAL_HEADER = 'x-device-credential';
const STORAGE_KEY = 'commander_device_credentials_v1';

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
