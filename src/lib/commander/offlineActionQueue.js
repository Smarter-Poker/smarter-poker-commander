/**
 * Explicit Weak-Wi-Fi Pending Action Queue (Phase 4 Item #15)
 *
 * Pure localStorage-backed write queue keyed per venue. Stores failed-due-to-
 * network staff write requests alongside their exact original Idempotency-Key
 * so an explicit user-tapped Retry Now replays safely with server-side
 * deduplication (zero double-charges).
 *
 * POLICY: ZERO automatic background polling, timers, or silent retry loops.
 * Queued writes ONLY execute when staff explicitly tap Retry Now, or are
 * removed when staff tap Discard.
 */
import { commanderFetch } from './commanderFetch';
import { readJson } from './apiShape';

export const PENDING_ACTIONS_PREFIX = 'commander_pending_actions_v1:';
export const PENDING_ACTIONS_EVENT = 'commander-pending-actions-change';
export const MAX_PENDING_ACTIONS = 50;
export const PENDING_ACTION_TTL_MS = 24 * 60 * 60 * 1000;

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
 */
export function listPendingActions(venueId, nowMs = Date.now()) {
  if (venueId === null || venueId === undefined || String(venueId).trim() === '') return [];
  const raw = readRaw(venueId);
  const valid = pruneValid(raw, nowMs).slice(-MAX_PENDING_ACTIONS);
  if (valid.length !== raw.length) {
    writeRaw(venueId, valid);
  }
  return valid;
}

/**
 * Stores a network-failed write action under `venueId` with its original
 * Idempotency-Key so manual retry cannot double-apply.
 */
export function enqueuePendingAction(venueId, {
  url,
  method = 'POST',
  body = null,
  headers = {},
  idempotencyKey = '',
  label = 'Pending Action',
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

  const safeHeaders = {};
  if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      if (typeof v === 'string' && k.toLowerCase() !== 'authorization') {
        safeHeaders[k] = v;
      }
    }
  }

  const record = {
    id: generateId(),
    venueId: String(venueId).trim(),
    url: url.trim(),
    method: String(method || 'POST').toUpperCase(),
    body: body === undefined ? null : body,
    headers: safeHeaders,
    idempotencyKey: trimmedKey,
    label: typeof label === 'string' && label.trim() ? label.trim().slice(0, 140) : 'Pending Action',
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

/**
 * Explicitly retries ONE queued action after a user tap.
 * Re-sends the EXACT original `Idempotency-Key` header (and preserves any
 * `idempotency_key` inside the JSON body) so the server deduplicates safely.
 */
export async function retryPendingAction(venueId, id, fetchImpl = commanderFetch) {
  const items = listPendingActions(venueId);
  const item = items.find((entry) => entry.id === id);
  if (!item) {
    return { ok: false, status: 404, error: 'Pending Action Not Found', item: null };
  }

  const headers = {
    'Content-Type': 'application/json',
    ...(item.headers && typeof item.headers === 'object' ? item.headers : {}),
    'Idempotency-Key': item.idempotencyKey,
  };

  let bodyPayload;
  if (item.body !== null && item.body !== undefined) {
    if (typeof item.body === 'string') {
      bodyPayload = item.body;
    } else {
      bodyPayload = JSON.stringify(item.body);
    }
  }

  const fetcher = typeof fetchImpl === 'function' ? fetchImpl : commanderFetch;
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
    const errMsg = extractMessage(json, `Retry Failed (${res.status})`);
    const updated = listPendingActions(venueId).map((entry) => (
      entry.id === item.id ? { ...entry, lastError: errMsg } : entry
    ));
    writeRaw(venueId, updated);
    emitChange(venueId, updated.length);
    return { ok: false, status: res.status, error: errMsg, json, item };
  } catch (err) {
    const errMsg = isNetworkWriteError(err)
      ? 'Still Offline. Check Wi-Fi And Tap Retry Now.'
      : (err?.message || 'Retry Failed');
    const updated = listPendingActions(venueId).map((entry) => (
      entry.id === item.id ? { ...entry, lastError: errMsg } : entry
    ));
    writeRaw(venueId, updated);
    emitChange(venueId, updated.length);
    return { ok: false, status: 0, error: errMsg, item };
  }
}

export default {
  PENDING_ACTIONS_PREFIX,
  PENDING_ACTIONS_EVENT,
  MAX_PENDING_ACTIONS,
  PENDING_ACTION_TTL_MS,
  isNetworkWriteError,
  listPendingActions,
  enqueuePendingAction,
  removePendingAction,
  clearPendingActions,
  retryPendingAction,
};
