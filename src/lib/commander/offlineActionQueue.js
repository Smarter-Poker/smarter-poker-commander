/**
 * Explicit Weak-Wi-Fi Pending Action Queue (Phase 4 Item #15 / Phase 5 Hardened)
 *
 * Pure localStorage-backed write queue keyed per venue. Stores failed-due-to-
 * network staff write requests alongside their exact original Idempotency-Key
 * so an explicit user-tapped Retry Now replays safely with server-side
 * deduplication (zero double-charges).
 *
 * SECURITY: Strips all auth/override headers (authorization, x-staff-session,
 * x-staff-override, cookie, x-csrf-token) and recursively strips sensitive PIN
 * and override body keys (override_staff_session, approver_pin, owner_pin,
 * pin_code) before persisting, flagging `requiresPinReauth: true` when any
 * credential material was stripped.
 *
 * POLICY: ZERO automatic background polling, timers, or silent retry loops.
 * Queued writes ONLY execute when staff explicitly tap Retry Now, or are
 * removed when staff tap Discard.
 */
import { commanderFetch } from './commanderFetch';
import { readJson } from './apiShape';
import { offlineWriteContext } from './offlineContext';

export const PENDING_ACTIONS_PREFIX = 'commander_pending_actions_v1:';
export const PENDING_ACTIONS_EVENT = 'commander-pending-actions-change';
export const MAX_PENDING_ACTIONS = 50;
export const PENDING_ACTION_TTL_MS = 24 * 60 * 60 * 1000;

export const SENSITIVE_HEADER_KEYS = Object.freeze([
  'authorization',
  'x-staff-session',
  'x-device-credential',
  'x-staff-override',
  'x-approver-pin',
  'x-approver-qr',
  'cookie',
  'x-csrf-token',
]);

const PIN_OVERRIDE_HEADER_SET = new Set([
  'x-staff-override',
  'x-approver-pin',
  'x-approver-qr',
]);

export const SENSITIVE_BODY_KEYS = Object.freeze([
  'override_staff_session',
  'approver_pin',
  'approver_qr',
  'second_staff_pin',
  'dual_custody_pin',
  'owner_pin',
  'pin_code',
]);

const SENSITIVE_HEADER_SET = new Set(SENSITIVE_HEADER_KEYS);
const SENSITIVE_BODY_SET = new Set(SENSITIVE_BODY_KEYS);

const ALREADY_APPLIED_409_CODES = new Set([
  'ALREADY_PROCESSED',
  'ALREADY_SENT_TODAY',
  'DUPLICATE_IDEMPOTENCY_KEY',
  'IDEMPOTENCY_REPLAY',
]);

const memoryStore = new Map();

function storageKeyFor(venueId) {
  const id = venueId !== null && venueId !== undefined && String(venueId).trim() !== ''
    ? String(venueId).trim()
    : 'default';
  return `${PENDING_ACTIONS_PREFIX}${id}`;
}

function hasLocalStorage() {
  try {
    return typeof window !== 'undefined' && Boolean(window.localStorage) && typeof window.localStorage.getItem === 'function';
  } catch {
    return false;
  }
}

function sanitizeHeaders(headers) {
  const safeHeaders = {};
  let stripped = false;
  let pinStripped = false;
  if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      const lower = String(k).toLowerCase();
      if (SENSITIVE_HEADER_SET.has(lower)) {
        if (v !== undefined && v !== null && v !== '') {
          stripped = true;
          if (PIN_OVERRIDE_HEADER_SET.has(lower)) pinStripped = true;
        }
        continue;
      }
      if (typeof v === 'string') {
        safeHeaders[k] = v;
      }
    }
  }
  return { safeHeaders, stripped, pinStripped };
}

function sanitizeBodyDeep(value) {
  if (value === null || value === undefined) {
    return { safeBody: null, stripped: false };
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        const parsed = JSON.parse(value);
        const nested = sanitizeBodyDeep(parsed);
        return {
          safeBody: nested.stripped ? JSON.stringify(nested.safeBody) : value,
          stripped: nested.stripped,
        };
      } catch {
        return { safeBody: value, stripped: false };
      }
    }
    return { safeBody: value, stripped: false };
  }
  if (Array.isArray(value)) {
    let stripped = false;
    const out = value.map((entry) => {
      const res = sanitizeBodyDeep(entry);
      if (res.stripped) stripped = true;
      return res.safeBody;
    });
    return { safeBody: out, stripped };
  }
  if (typeof value === 'object') {
    let stripped = false;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_BODY_SET.has(String(k).toLowerCase())) {
        if (v !== undefined && v !== null && v !== '') stripped = true;
        continue;
      }
      const nested = sanitizeBodyDeep(v);
      if (nested.stripped) stripped = true;
      out[k] = nested.safeBody;
    }
    return { safeBody: out, stripped };
  }
  return { safeBody: value, stripped: false };
}

function scrubPersistedRecord(item) {
  const h = sanitizeHeaders(item.headers);
  const b = sanitizeBodyDeep(item.body);
  const mutated = h.stripped || b.stripped;
  return {
    mutated,
    record: mutated
      ? {
        ...item,
        headers: h.safeHeaders,
        body: b.safeBody,
        requiresPinReauth: Boolean(item.requiresPinReauth || h.stripped || b.stripped),
      }
      : item,
  };
}

function readRaw(venueId) {
  const key = storageKeyFor(venueId);
  if (hasLocalStorage()) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  const mem = memoryStore.get(key);
  return Array.isArray(mem) ? [...mem] : [];
}

function writeRaw(venueId, items) {
  const key = storageKeyFor(venueId);
  const capped = Array.isArray(items) ? items.slice(-MAX_PENDING_ACTIONS) : [];
  if (hasLocalStorage()) {
    try {
      if (capped.length === 0) {
        window.localStorage.removeItem(key);
      } else {
        window.localStorage.setItem(key, JSON.stringify(capped));
      }
      return true;
    } catch {
      return false;
    }
  }
  if (capped.length === 0) memoryStore.delete(key);
  else memoryStore.set(key, capped);
  return true;
}

function emitChange(venueId, count) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    if (typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(PENDING_ACTIONS_EVENT, {
        detail: { venueId: String(venueId ?? ''), count },
      }));
    }
  } catch {
    // ignore restricted event environments
  }
}

function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `pending_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function pruneValid(items, nowMs = Date.now()) {
  if (!Array.isArray(items)) return [];
  return items.filter((item) => {
    if (!item || typeof item !== 'object') return false;
    if (typeof item.url !== 'string' || !item.url.trim()) return false;
    const ts = Number(item.createdAt);
    if (!Number.isFinite(ts)) return false;
    return nowMs - ts <= PENDING_ACTION_TTL_MS;
  });
}

function extractMessage(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function extractCode(json) {
  if (!json || typeof json !== 'object') return '';
  return String(json.code || json.error?.code || '').trim().toUpperCase();
}

/**
 * Returns true when a caught error represents a network / offline failure
 * (rather than an AbortError or application logic bug).
 */
export function isNetworkWriteError(err) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (!err) return false;
  if (err.name === 'AbortError') return false;
  if (err instanceof TypeError) return true;
  const msg = String(err.message || err).toLowerCase();
  return (
    msg.includes('failed to fetch')
    || msg.includes('networkerror')
    || msg.includes('network error')
    || msg.includes('load failed')
    || msg.includes('err_internet_disconnected')
    || msg.includes('network request failed')
  );
}

/**
 * Lists all non-expired pending actions for `venueId` in chronological order.
 * Also scrubs any legacy credential fields on read so tokens never linger.
 */
export function listPendingActions(venueId, nowMs = Date.now()) {
  if (venueId === null || venueId === undefined || String(venueId).trim() === '') return [];
  const raw = readRaw(venueId);
  let mutated = false;
  const valid = pruneValid(raw, nowMs).slice(-MAX_PENDING_ACTIONS).map((item) => {
    const scrubbed = scrubPersistedRecord(item);
    if (scrubbed.mutated) mutated = true;
    return scrubbed.record;
  });
  if (valid.length !== raw.length || mutated) {
    writeRaw(venueId, valid);
  }
  return valid;
}

/**
 * Stores a network-failed write action under `venueId` with its original
 * Idempotency-Key so manual retry cannot double-apply. Strips all auth/override
 * headers and PIN/override body keys prior to persistence.
 */
export function enqueuePendingAction(venueId, {
  url,
  method = 'POST',
  body = null,
  headers = {},
  idempotencyKey = '',
  label = 'Pending Action',
  requiresPinReauth = false,
} = {}) {
  if (venueId === null || venueId === undefined || String(venueId).trim() === '') return null;
  if (typeof url !== 'string' || !url.trim()) return null;

  const trimmedKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
    ? idempotencyKey.trim()
    : generateId();

  const existing = listPendingActions(venueId);
  const duplicate = existing.find((item) => item.idempotencyKey === trimmedKey);
  if (duplicate) {
    return duplicate;
  }

  const headerSanitized = sanitizeHeaders(headers);
  const bodySanitized = sanitizeBodyDeep(body === undefined ? null : body);

  const staffContext = offlineWriteContext();
  const record = {
    id: generateId(),
    venueId: String(venueId).trim(),
    // Who saved it: another person's session must never send it as their own.
    ...(staffContext ? { staffContext } : {}),
    url: url.trim(),
    method: String(method || 'POST').toUpperCase(),
    body: bodySanitized.safeBody,
    headers: headerSanitized.safeHeaders,
    idempotencyKey: trimmedKey,
    label: typeof label === 'string' && label.trim() ? label.trim().slice(0, 140) : 'Pending Action',
    requiresPinReauth: Boolean(requiresPinReauth || headerSanitized.pinStripped || bodySanitized.stripped),
    createdAt: Date.now(),
    lastError: null,
  };

  const next = [...existing, record].slice(-MAX_PENDING_ACTIONS);
  writeRaw(venueId, next);
  emitChange(venueId, next.length);
  return record;
}

/**
 * Removes one pending action by id (called on explicit Discard or successful Retry Now).
 */
export function removePendingAction(venueId, id) {
  if (!id || venueId === null || venueId === undefined) return false;
  const existing = listPendingActions(venueId);
  const next = existing.filter((item) => item.id !== id);
  if (next.length === existing.length) return false;
  writeRaw(venueId, next);
  emitChange(venueId, next.length);
  return true;
}

/**
 * Clears all pending actions for `venueId`.
 */
export function clearPendingActions(venueId) {
  if (venueId === null || venueId === undefined) return;
  writeRaw(venueId, []);
  emitChange(venueId, 0);
}

function updateItemLastError(venueId, itemId, errMsg) {
  const updated = listPendingActions(venueId).map((entry) => (
    entry.id === itemId ? { ...entry, lastError: errMsg } : entry
  ));
  writeRaw(venueId, updated);
  emitChange(venueId, updated.length);
}

/**
 * Explicitly retries ONE queued action after a user tap.
 * Re-sends the EXACT original `Idempotency-Key` header (and preserves any
 * `idempotency_key` inside the JSON body) so the server deduplicates safely.
 *
 * Accepts either:
 *   retryPendingAction(venueId, id, fetchImpl, options)
 *   retryPendingAction(venueId, id, options)
 * where `options` may pass ephemeral `extraHeaders` and `extraBody` (e.g. fresh
 * Manager PIN re-authorization) that are NEVER written back to localStorage.
 */
export async function retryPendingAction(venueId, id, fetchImplOrOptions = commanderFetch, maybeOptions = null) {
  const items = listPendingActions(venueId);
  const item = items.find((entry) => entry.id === id);
  if (!item) {
    return { ok: false, status: 404, error: 'Pending Action Not Found', item: null };
  }
  if (item.staffContext && item.staffContext !== offlineWriteContext()) {
    return { ok: false, status: 403, error: 'Saved By Another Staff Member. They Must Sign In To Send It, Or Discard It.', item };
  }

  let fetcher = commanderFetch;
  let options = {};
  if (typeof fetchImplOrOptions === 'function') {
    fetcher = fetchImplOrOptions;
    options = maybeOptions && typeof maybeOptions === 'object' ? maybeOptions : {};
  } else if (fetchImplOrOptions && typeof fetchImplOrOptions === 'object') {
    options = fetchImplOrOptions;
    if (typeof options.fetchImpl === 'function') fetcher = options.fetchImpl;
  }

  const extraHeaders = options.extraHeaders && typeof options.extraHeaders === 'object' ? options.extraHeaders : {};
  const extraBody = options.extraBody && typeof options.extraBody === 'object' ? options.extraBody : null;

  const headers = {
    'Content-Type': 'application/json',
    ...(item.headers && typeof item.headers === 'object' ? item.headers : {}),
    ...extraHeaders,
    'Idempotency-Key': item.idempotencyKey,
  };

  let bodyPayload;
  if (item.body !== null && item.body !== undefined) {
    if (typeof item.body === 'string') {
      if (extraBody) {
        try {
          const parsed = JSON.parse(item.body);
          bodyPayload = JSON.stringify(parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? { ...parsed, ...extraBody }
            : parsed);
        } catch {
          bodyPayload = item.body;
        }
      } else {
        bodyPayload = item.body;
      }
    } else if (typeof item.body === 'object' && !Array.isArray(item.body)) {
      bodyPayload = JSON.stringify(extraBody ? { ...item.body, ...extraBody } : item.body);
    } else {
      bodyPayload = JSON.stringify(item.body);
    }
  } else if (extraBody) {
    bodyPayload = JSON.stringify(extraBody);
  }

  try {
    const res = await fetcher(item.url, {
      method: item.method || 'POST',
      headers,
      ...(bodyPayload !== undefined ? { body: bodyPayload } : {}),
    });
    const json = await readJson(res);
    if (res.ok && json?.success !== false) {
      removePendingAction(venueId, item.id);
      return { ok: true, status: res.status, json, item };
    }

    const code = extractCode(json);
    if (res.status === 409) {
      const isAlreadyApplied = json?.replayed === true
        || json?.data?.replayed === true
        || ALREADY_APPLIED_409_CODES.has(code);
      if (isAlreadyApplied) {
        removePendingAction(venueId, item.id);
        return { ok: true, resolvedReplay: true, status: 409, code, json, item };
      }
      const conflictMsg = extractMessage(json, 'Conflict While Syncing Action. Review Current State Before Retrying.');
      updateItemLastError(venueId, item.id, conflictMsg);
      return { ok: false, status: 409, conflict: true, code, error: conflictMsg, json, item };
    }

    if (res.status === 401) {
      const authMsg = extractMessage(json, 'Staff Session Expired. Sign In Again Before Retrying.');
      updateItemLastError(venueId, item.id, authMsg);
      return { ok: false, status: 401, authExpired: true, code, error: authMsg, json, item };
    }

    if (res.status === 403) {
      const forbidMsg = extractMessage(json, 'Insufficient Permissions To Retry. Re-Authorize With Manager PIN.');
      updateItemLastError(venueId, item.id, forbidMsg);
      return { ok: false, status: 403, forbidden: true, code, error: forbidMsg, json, item };
    }

    const errMsg = extractMessage(json, `Retry Failed (${res.status})`);
    updateItemLastError(venueId, item.id, errMsg);
    return { ok: false, status: res.status, code, error: errMsg, json, item };
  } catch (err) {
    const errMsg = isNetworkWriteError(err)
      ? 'Still Offline. Check Wi-Fi And Tap Retry Now.'
      : (err?.message || 'Retry Failed');
    updateItemLastError(venueId, item.id, errMsg);
    return { ok: false, status: 0, error: errMsg, item };
  }
}

export default {
  PENDING_ACTIONS_PREFIX,
  PENDING_ACTIONS_EVENT,
  MAX_PENDING_ACTIONS,
  PENDING_ACTION_TTL_MS,
  SENSITIVE_HEADER_KEYS,
  SENSITIVE_BODY_KEYS,
  isNetworkWriteError,
  listPendingActions,
  enqueuePendingAction,
  removePendingAction,
  clearPendingActions,
  retryPendingAction,
};
