/**
 * Commander Fetch Wrapper
 * Centralized fetch with automatic auth headers & 401 self-heal.
 *
 * Usage:
 *   import { commanderFetch, commanderFetchJSON } from '@/lib/commander/commanderFetch';
 *
 *   // Raw response (caller handles .json()):
 *   const res = await commanderFetch('/api/commander/tables?venue_id=xxx');
 *
 *   // Auto-parsed JSON with !ok error throwing:
 *   const data = await commanderFetchJSON('/api/commander/cashier', { method: 'POST', body: JSON.stringify(payload) });
 *
 * Features:
 * - Automatically injects Authorization + x-staff-session headers
 * - Auto-adds Content-Type: application/json on POST/PUT/PATCH (when body is present)
 * - Skips Authorization header if token is empty (PIN-based terminal staff)
 * - On 401, silently re-mints the signed staff session from the live
 *   Smarter.Poker session and retries ONCE before telling anyone
 * - Merges caller-provided headers (caller headers take precedence)
 * - Returns the raw Response object (caller handles .json())
 */
import { getToken, getStaffSession } from './clientAuth';
import { refreshStaffSession } from './staffSession';

function isNonJsonBody(body) {
  if (typeof FormData !== 'undefined' && body instanceof FormData) return true;
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return true;
  if (typeof Blob !== 'undefined' && body instanceof Blob) return true;
  if (typeof ArrayBuffer !== 'undefined' && (body instanceof ArrayBuffer || ArrayBuffer.isView(body))) return true;
  if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) return true;
  return false;
}

function collectCallerHeaders(rawHeaders, headerMap) {
  if (!rawHeaders) return;
  if (typeof Headers !== 'undefined' && rawHeaders instanceof Headers) {
    rawHeaders.forEach((value, key) => {
      headerMap.set(key.toLowerCase(), { name: key, value });
    });
    return;
  }
  if (Array.isArray(rawHeaders)) {
    for (const entry of rawHeaders) {
      if (Array.isArray(entry) && entry.length >= 2 && entry[0] != null) {
        const key = String(entry[0]);
        headerMap.set(key.toLowerCase(), { name: key, value: entry[1] });
      }
    }
    return;
  }
  if (typeof rawHeaders === 'object') {
    for (const [key, value] of Object.entries(rawHeaders)) {
      if (value !== undefined) {
        headerMap.set(key.toLowerCase(), { name: key, value });
      }
    }
  }
}

function buildHeaders(opts) {
  const token = getToken();
  const staffSession = getStaffSession();
  const headerMap = new Map();

  if (staffSession) {
    headerMap.set('x-staff-session', { name: 'x-staff-session', value: staffSession });
  }

  // Caller headers take precedence, matched case-insensitively to avoid duplicates
  collectCallerHeaders(opts.headers, headerMap);

  // Only add Authorization if we actually have a token and caller didn't supply one
  if (token && !headerMap.has('authorization')) {
    headerMap.set('authorization', { name: 'Authorization', value: `Bearer ${token}` });
  }

  // Auto-add Content-Type: application/json for mutation methods (including DELETE)
  // when a JSON-like body is present, NEVER overriding FormData/binary bodies
  const method = (opts.method || 'GET').toUpperCase();
  const hasBody = opts.body !== undefined && opts.body !== null && opts.body !== '';
  if (
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) &&
    hasBody &&
    !isNonJsonBody(opts.body) &&
    !headerMap.has('content-type')
  ) {
    headerMap.set('content-type', { name: 'Content-Type', value: 'application/json' });
  }

  const mergedHeaders = {};
  for (const { name, value } of headerMap.values()) {
    mergedHeaders[name] = value;
  }
  return mergedHeaders;
}

function sessionContext(raw) {
  try {
    const staff = JSON.parse(raw);
    return JSON.stringify([String(staff.venue_id), staff.user_id, staff.id, staff.role]);
  } catch { return raw; }
}

// The admin PIN gate runs before staff authorization. Its 401 belongs to
// the requesting panel. Renewing a staff session cannot unlock an admin PIN.
async function isAdminPinChallenge(url, response) {
  if (typeof window === 'undefined' || response.status !== 401 ||
      response.headers?.get?.('X-Commander-Admin-Pin') !== 'required' || response.redirected) return false;
  try {
    const target = new URL(url, window.location.origin);
    if (target.origin !== window.location.origin || !/^\/api\/(?:commander\/)?admin\//.test(target.pathname)) return false;
    const body = await response.clone().json();
    return body?.error === 'Admin PIN Required';
  } catch {
    return false;
  }
}

function announceUnauthorized(url) {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem('commander_return_url', window.location.pathname);
  } catch (e) { console.warn('[App] Handled exception:', e); }
  // Throttle: one announcement per 10s, no matter how many polls 401.
  const now = Date.now();
  if (!window.__commander_401_at || now - window.__commander_401_at > 10000) {
    window.__commander_401_at = now;
    try {
      window.dispatchEvent(new CustomEvent('commander:unauthorized', {
        detail: { url: typeof url === 'string' ? url : String(url) }
      }));
    } catch (e) { console.warn('[App] Handled exception:', e); }
  }
}

// A request body that is a stream can only be sent once; everything else
// (string / FormData / Blob / URLSearchParams / ArrayBuffer) is safe to resend.
function isRetryable(opts) {
  const body = opts.body;
  if (body == null) return true;
  if (typeof body === 'string') return true;
  if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) return false;
  return true;
}

/**
 * Fetch wrapper that auto-injects Commander auth headers.
 * @param {string} url - API URL
 * @param {RequestInit} [opts] - Standard fetch options
 * @returns {Promise<Response>}
 */
export async function commanderFetch(url, opts = {}) {
  const initialSession = getStaffSession();
  let response = await fetch(url, { ...opts, headers: buildHeaders(opts) });

  // 401 = token expired, invalid, or the route requires a session this client
  // does not have.
  //
  // 2026-08-20: this used to swallow the 401 and return a FABRICATED HTTP 200
  // carrying a hardcoded club. The real 401 is now passed through so callers
  // can handle it, and CommanderLayout surfaces a banner.
  //
  // 2026-09-03 SELF-HEAL: the signed `commander_staff` session has a 7-day
  // TTL, is invalidated whenever the signing secret rotates, and was being
  // mutated client-side by the club switcher (which breaks its HMAC). In all
  // of those cases the user's Smarter.Poker session was still perfectly
  // valid - only the derived Commander token had gone stale - yet the app
  // painted "Your Session Is Not Valid" and sent them back to a login page.
  // A stale derived token is not a reason to ask a signed-in user for their
  // password: re-mint it from the live session and retry the request once.
  // Only if THAT fails do we announce the 401.
  if (response.status === 401 && typeof window !== 'undefined' && !opts.__commanderRetried) {
    if (await isAdminPinChallenge(url, response)) return response;
    if (sessionContext(initialSession) !== sessionContext(getStaffSession())) return response;
    let healed = false;
    try { healed = await refreshStaffSession(); } catch { healed = false; }
    if (initialSession && sessionContext(initialSession) !== sessionContext(getStaffSession())) return response;
    if (healed && isRetryable(opts)) {
      const retryOpts = { ...opts, __commanderRetried: true };
      response = await fetch(url, { ...retryOpts, headers: buildHeaders(retryOpts) });
    }
  }

  if (response.status === 401 && !(await isAdminPinChallenge(url, response))) {
    announceUnauthorized(url);
    return response;
  }

  return response;
}

/**
 * Convenience: commanderFetch + auto-parse JSON + throw on !ok.
 * @param {string} url
 * @param {RequestInit} [opts]
 * @returns {Promise<any>} parsed JSON
 */
export async function commanderFetchJSON(url, opts = {}) {
  const res = await commanderFetch(url, opts);
  if (!res.ok) {
    let errorMsg = `Request Failed (${res.status})`;
    try {
      const body = await res.json();
      const extracted =
        (typeof body?.error === 'string' && body.error.trim()) ||
        (typeof body?.error?.message === 'string' && body.error.message.trim()) ||
        (typeof body?.message === 'string' && body.message.trim()) ||
        '';
      if (extracted) errorMsg = extracted;
    } catch (e) { console.warn('[App] Handled exception:', e); }
    throw new Error(errorMsg);
  }
  return res.json();
}
