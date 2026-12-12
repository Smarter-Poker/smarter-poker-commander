/**
 * apiShape - read a Commander API answer without trusting its shape
 * (2026-11-28, hardened Round 2A).
 *
 * Staff pages used to read `json.data.entries || []` straight off the
 * response. An API can legitimately answer with an error body, an empty
 * object, `data: null` or `data: []`, and every one of those white-screened a
 * page: `null.entries` throws, and on an array `[].entries` is
 * Array.prototype.entries - a FUNCTION, which `|| []` keeps and React then
 * calls as a state updater ("Cannot convert undefined or null to object").
 * Nine pages crashed that way (scripts/check-api-resilience.mjs found them).
 *
 * Read the payload once, here, and give every field a default of its kind:
 *   apiData(json)            the `data` object, or {} when it is not a plain object
 *   asArray(v)               v when it is an array, else []
 *   asObject(v)              v when it is a plain object, else {}
 *   asNumber(v, fallback)    a finite number, else fallback
 *   apiFailed(res, json)     true for a non-2xx answer or an error body
 *   apiError(res, json, what) "Could Not Load <what>" with the server's reason
 *   apiError(json, fallback)  unwraps string or `{ code, message }` error object
 */

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function asObject(v) {
  return isPlainObject(v) ? v : {};
}

export function asArray(v) {
  return Array.isArray(v) ? v : [];
}

export function asNumber(v, fallback = 0) {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function apiData(json) {
  return isPlainObject(json) ? asObject(json.data) : {};
}

export function apiFailed(res, json) {
  if (res && res.ok === false) return true;
  if (!isPlainObject(json)) return true;
  return json.success === false || (json.error != null && json.success !== true);
}

/**
 * Extract a human-readable error message from a Commander API JSON payload.
 * Handles both `{ error: 'String' }`, `{ error: { code, message } }`, and
 * `{ message: 'String' }` envelopes cleanly.
 */
export function extractErrorMessage(json, fallback = '') {
  if (isPlainObject(json)) {
    if (typeof json.error === 'string' && json.error.trim()) {
      return json.error.trim();
    }
    if (isPlainObject(json.error) && typeof json.error.message === 'string' && json.error.message.trim()) {
      return json.error.message.trim();
    }
    if (typeof json.message === 'string' && json.message.trim()) {
      return json.message.trim();
    }
  }
  return fallback;
}

/**
 * Format an API error message.
 * Supports two call signatures:
 *  1) 2-arg unwrap: `apiError(json, fallback)` -> returns unwrapped error message
 *     (from string `json.error`, structured `{ code, message }` object, or `json.message`),
 *     falling back to `fallback`.
 *  2) 3-arg page banner: `apiError(res, json, what = 'This Page')` ->
 *     returns `"Could Not Load <what> (<status>): <reason>"`.
 */
export function apiError(res, json, what) {
  if (what === undefined && typeof json === 'string') {
    return extractErrorMessage(res, json);
  }
  const label = what || 'This Page';
  let reason = '';
  if (isPlainObject(json)) {
    if (typeof json.error === 'string' && json.error.trim()) {
      reason = json.error.trim();
    } else if (
      isPlainObject(json.error) &&
      typeof json.error.code === 'string' &&
      typeof json.error.message === 'string' &&
      json.error.message.trim()
    ) {
      reason = json.error.message.trim();
    }
  }
  const status = res && res.status && !res.ok ? ` (${res.status})` : '';
  return `Could Not Load ${label}${status}${reason ? `: ${reason}` : ''}`;
}

/** res.json() that returns null on a broken or empty body, while re-throwing AbortError. */
export async function readJson(res) {
  try {
    return await res.json();
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    return null;
  }
}
