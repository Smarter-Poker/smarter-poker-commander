/**
 * Paired Wall TV Device-Credential Fetch Helper
 *
 * Dynamically imported by src/lib/commander/commanderFetch.js ONLY when:
 *   - running in a browser with NO signed staff session,
 *   - a paired TV floor device credential exists in localStorage, and
 *   - the request is a read-only GET to /api/commander/*.
 *
 * Keeps First-Load JS delta on staff screens at ~0 bytes while allowing
 * zero-login Fire TV / Wall TV displays paired via /tv to authenticate every
 * read-only TV display feed without triggering staff session refresh loops.
 */
import { getStaffSession } from './clientAuth';
import {
  DEVICE_CREDENTIAL_HEADER,
  clearDeviceCredential,
  getDeviceCredential,
  isDeviceCredentialRefusal,
} from './deviceCredentialClient';

const CRED_STORAGE_KEY = 'commander_device_credentials_v1';
const PAIRED_TV_KEY = 'commander_paired_tv_v1';

function collectHeadersCaseInsensitive(rawHeaders) {
  const map = new Map();
  if (!rawHeaders) return map;
  if (typeof Headers !== 'undefined' && rawHeaders instanceof Headers) {
    rawHeaders.forEach((value, key) => map.set(key.toLowerCase(), { name: key, value }));
    return map;
  }
  if (Array.isArray(rawHeaders)) {
    for (const entry of rawHeaders) {
      if (Array.isArray(entry) && entry.length >= 2 && entry[0] != null) {
        const key = String(entry[0]);
        map.set(key.toLowerCase(), { name: key, value: entry[1] });
      }
    }
    return map;
  }
  if (typeof rawHeaders === 'object') {
    for (const [key, value] of Object.entries(rawHeaders)) {
      if (value !== undefined) map.set(key.toLowerCase(), { name: key, value });
    }
  }
  return map;
}

function readVenueParamFromUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''), 'http://localhost');
    return String(parsed.searchParams.get('venue_id') || parsed.searchParams.get('venue') || '').trim();
  } catch {
    return '';
  }
}

function readPairedTvVenueId() {
  try {
    const raw = window.localStorage.getItem(PAIRED_TV_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    return parsed?.venue_id !== undefined && parsed?.venue_id !== null
      ? String(parsed.venue_id).trim()
      : '';
  } catch {
    return '';
  }
}

function findSoleRoomCredentialVenueId() {
  try {
    const raw = window.localStorage.getItem(CRED_STORAGE_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
    const roomVenues = Object.keys(parsed)
      .filter((k) => k.endsWith(':room'))
      .map((k) => k.slice(0, -5))
      .filter(Boolean);
    return roomVenues.length === 1 ? roomVenues[0] : '';
  } catch {
    return '';
  }
}

/**
 * Resolve which venue's room-scoped TV credential should authenticate `url`.
 * Priority: request URL ?venue_id= -> window.location.search ?venue_id= ->
 * commander_paired_tv_v1.venue_id -> sole `:room` credential slot.
 */
export function resolvePairedTvVenueId(url) {
  if (typeof window === 'undefined') return '';
  const fromReq = readVenueParamFromUrl(url);
  if (fromReq) return fromReq;
  const fromPage = readVenueParamFromUrl(window.location?.search ? `/?${window.location.search.replace(/^\?/, '')}` : '');
  if (fromPage) return fromPage;
  const fromPaired = readPairedTvVenueId();
  if (fromPaired) return fromPaired;
  return findSoleRoomCredentialVenueId();
}

export async function fetchWithPairedTvCredential(url, opts = {}, fallbackFetch) {
  const method = String(opts?.method || 'GET').toUpperCase();
  if (
    typeof window === 'undefined' ||
    method !== 'GET' ||
    typeof url !== 'string' ||
    !url.includes('/api/commander/') ||
    getStaffSession()
  ) {
    return fallbackFetch(url, opts);
  }

  const headerMap = collectHeadersCaseInsensitive(opts?.headers);
  if (headerMap.has('x-staff-session') || headerMap.has(DEVICE_CREDENTIAL_HEADER)) {
    return fallbackFetch(url, opts);
  }

  const venueId = resolvePairedTvVenueId(url);
  const token = venueId ? getDeviceCredential(venueId, null) : '';
  if (!token) {
    return fallbackFetch(url, opts);
  }

  headerMap.set(DEVICE_CREDENTIAL_HEADER, { name: DEVICE_CREDENTIAL_HEADER, value: token });
  const mergedHeaders = {};
  for (const { name, value } of headerMap.values()) {
    mergedHeaders[name] = value;
  }

  const res = await fetch(url, { ...opts, headers: mergedHeaders });
  if (res.status === 401) {
    const json = await res.clone().json().catch(() => null);
    if (isDeviceCredentialRefusal(res.status, json)) {
      if (getDeviceCredential(venueId, null) === token) {
        clearDeviceCredential(venueId, null);
      }
      try {
        const pairedRaw = window.localStorage.getItem(PAIRED_TV_KEY);
        const paired = pairedRaw ? JSON.parse(pairedRaw) : null;
        if (paired && String(paired.venue_id) === String(venueId)) {
          window.localStorage.removeItem(PAIRED_TV_KEY);
        }
      } catch { /* ignore */ }
    }
  }
  return res;
}
