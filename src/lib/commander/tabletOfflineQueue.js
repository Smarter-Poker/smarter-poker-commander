/**
 * Tablet Offline Queue (Wave 4)
 *
 * Scoped `localStorage` mutation queue for table & dealer tablet verification
 * actions (`verify` and `verify-batch`), keyed by `venueId` + `tableNumber`,
 * carrying stable `X-Idempotency-Key` UUIDs and capped at 50 items.
 *
 * Flush policy:
 *  - 2xx response -> drop item (synced)
 *  - 4xx response -> drop item (permanent conflict/already verified; never wedges queue)
 *  - 5xx or network throw -> keep item for next reconnect/online retry
 */

export const MAX_TABLET_QUEUE_ITEMS = 50;
export const TABLET_QUEUE_PREFIX = 'commander_tablet_offline_q_';
export const TABLET_QUEUE_CHANGE_EVENT = 'commander-tablet-offline-queue-change';

// Per-key in-memory flush lock to serialize concurrent flushes and prevent duplicate replay.
const flushingKeys = new Map();
// Monotonic per-key clear generation so a revocation wipe mid-flush cannot resurrect cleared items.
const clearGenerationByKey = new Map();

function bumpClearGeneration(key) {
  clearGenerationByKey.set(key, (clearGenerationByKey.get(key) || 0) + 1);
}

function itemKeyId(item) {
  if (!item || typeof item !== 'object') return '';
  return String(item.id || item.idempotencyKey || '');
}

function getStorage() {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  return window.localStorage;
}

function hasExplicitScopeValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

export function isAllowedCommanderQueueUrl(url) {
  const raw = String(url || '');
  if (!raw.startsWith('/api/commander/')) return false;
  if (raw.includes('..') || raw.includes('\\') || /[\r\n]/.test(raw)) return false;
  return true;
}

export function tabletOfflineQueueKey(venueId, tableNumber) {
  const vid = venueId === null || venueId === undefined || String(venueId).trim() === ''
    ? 'default'
    : String(venueId).trim();
  const tbl = tableNumber === null || tableNumber === undefined || String(tableNumber).trim() === ''
    ? '0'
    : String(tableNumber).trim();
  return `${TABLET_QUEUE_PREFIX}${vid}_t${tbl}`;
}

export function createTabletIdempotencyKey() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* fallback below */
  }
  const bytes = new Uint8Array(16);
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
  } catch {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function readQueueByKey(storage, key) {
  if (!storage || !key) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item === 'object' && item.url) : [];
  } catch {
    return [];
  }
}

function writeQueueByKey(storage, key, items) {
  if (!storage || !key) return;
  try {
    if (!items || items.length === 0) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(items.slice(-MAX_TABLET_QUEUE_ITEMS)));
    }
  } catch {
    /* ignore storage quota failures */
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(TABLET_QUEUE_CHANGE_EVENT, { detail: { key, count: items ? items.length : 0 } }));
    } catch {
      /* ignore event dispatch failures */
    }
  }
}

function deriveDedupeKey(action) {
  if (action?.dedupeKey) return String(action.dedupeKey);
  const type = String(action?.actionType || 'verify');
  if (action?.entryId) return `${type}:${action.url || ''}:${action.entryId}`;
  if (Array.isArray(action?.entryIds) && action.entryIds.length > 0) {
    const sorted = [...action.entryIds].map(String).sort().join(',');
    return `${type}:${action.url || ''}:${sorted}`;
  }
  return `${type}:${action?.url || ''}:${JSON.stringify(action?.body || {})}`;
}

/**
 * Return queued actions for a specific venue + table.
 */
export function getPendingTabletActions(venueId, tableNumber) {
  const storage = getStorage();
  if (!storage || !hasExplicitScopeValue(venueId) || !hasExplicitScopeValue(tableNumber)) return [];
  return readQueueByKey(storage, tabletOfflineQueueKey(venueId, tableNumber));
}

/**
 * Return a Set of entry IDs currently queued for offline verify / verify-batch
 * so UI seat badges can render an optimistic "Syncing..." indicator.
 */
export function getPendingVerifyEntryIds(venueId, tableNumber) {
  const pending = getPendingTabletActions(venueId, tableNumber);
  const ids = new Set();
  for (const item of pending) {
    if (item.entryId) ids.add(String(item.entryId));
    if (Array.isArray(item.entryIds)) {
      for (const id of item.entryIds) {
        if (id !== null && id !== undefined && String(id)) ids.add(String(id));
      }
    }
  }
  return ids;
}

/**
 * Enqueue a tablet mutation into `localStorage` with stable UUID idempotency key.
 * Requires explicit `venueId`, `tableNumber`, and a relative `/api/commander/` URL.
 * Deduplicates matching pending actions and enforces MAX_TABLET_QUEUE_ITEMS (50).
 */
export function enqueueTabletAction(venueId, tableNumber, action = {}) {
  const storage = getStorage();
  if (
    !storage
    || !hasExplicitScopeValue(venueId)
    || !hasExplicitScopeValue(tableNumber)
    || !action
    || !isAllowedCommanderQueueUrl(action.url)
  ) {
    return { item: null, count: 0, deduplicated: false };
  }
  const key = tabletOfflineQueueKey(venueId, tableNumber);
  const existing = readQueueByKey(storage, key);
  const dedupeKey = deriveDedupeKey(action);

  const matchIdx = existing.findIndex(
    (entry) => entry.dedupeKey === dedupeKey || (action.idempotencyKey && entry.idempotencyKey === action.idempotencyKey)
  );

  if (matchIdx >= 0) {
    const current = existing[matchIdx];
    const updated = {
      ...current,
      body: action.body !== undefined ? action.body : current.body,
      label: action.label || current.label,
      seatNumber: action.seatNumber ?? current.seatNumber ?? null,
    };
    const nextList = [...existing];
    nextList[matchIdx] = updated;
    writeQueueByKey(storage, key, nextList);
    return { item: updated, count: nextList.length, deduplicated: true };
  }

  const idempotencyKey = String(action.idempotencyKey || createTabletIdempotencyKey());
  const item = {
    id: idempotencyKey,
    idempotencyKey,
    dedupeKey,
    actionType: String(action.actionType || 'verify'),
    url: String(action.url),
    method: String(action.method || 'POST').toUpperCase(),
    body: action.body && typeof action.body === 'object' ? action.body : {},
    entryId: action.entryId ? String(action.entryId) : null,
    entryIds: Array.isArray(action.entryIds) ? action.entryIds.map(String) : null,
    seatNumber: action.seatNumber ?? null,
    label: String(action.label || ''),
    createdAt: Date.now(),
    attempts: 0,
  };

  let nextList = [...existing, item];
  if (nextList.length > MAX_TABLET_QUEUE_ITEMS) {
    nextList = nextList.slice(nextList.length - MAX_TABLET_QUEUE_ITEMS);
  }
  writeQueueByKey(storage, key, nextList);
  return { item, count: nextList.length, deduplicated: false };
}

/**
 * Clear queued actions for a specific venue + table (used on remote revoke wipe).
 * Requires explicit `(venueId, tableNumber)` scoping; if both arguments are omitted
 * during a full device wipe, clears all tablet offline queue keys on the device.
 */
export function clearTabletOfflineQueue(venueId, tableNumber) {
  const storage = getStorage();
  if (!storage) return 0;

  if (venueId === undefined && tableNumber === undefined) {
    const keys = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && k.startsWith(TABLET_QUEUE_PREFIX)) keys.push(k);
    }
    for (const k of keys) {
      bumpClearGeneration(k);
      writeQueueByKey(storage, k, []);
    }
    for (const k of flushingKeys.keys()) {
      bumpClearGeneration(k);
    }
    return keys.length;
  }

  if (!hasExplicitScopeValue(venueId) || !hasExplicitScopeValue(tableNumber)) {
    return 0;
  }

  const key = tabletOfflineQueueKey(venueId, tableNumber);
  const existing = readQueueByKey(storage, key);
  bumpClearGeneration(key);
  writeQueueByKey(storage, key, []);
  return existing.length;
}

/**
 * Determine whether an error or missing response represents an offline / transient
 * network failure suitable for queuing.
 */
export function isTabletNetworkError(err, res = null) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (res && typeof res.status === 'number') {
    return res.status >= 500 || res.status === 0;
  }
  if (!err) return false;
  if (err?.name === 'AbortError') return false;
  return true;
}

async function executeFlushPass(storage, key, fetcher, skipIds = null) {
  const startClearGen = clearGenerationByKey.get(key) || 0;
  const snapshot = readQueueByKey(storage, key);
  const queue = skipIds && skipIds.size > 0
    ? snapshot.filter((item) => {
      const iid = itemKeyId(item);
      return !iid || !skipIds.has(iid);
    })
    : snapshot;

  if (queue.length === 0) {
    return {
      flushed: 0,
      succeeded: 0,
      dropped: 0,
      kept: 0,
      remaining: snapshot.length,
    };
  }

  const processedIds = new Set();
  const remaining = [];
  let succeeded = 0;
  let dropped = 0;
  let kept = 0;

  for (const item of queue) {
    const iid = itemKeyId(item);
    if (iid) processedIds.add(iid);
    if (!isAllowedCommanderQueueUrl(item?.url)) {
      dropped += 1;
      continue;
    }
    try {
      const res = await fetcher(item.url, {
        method: item.method || 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': item.idempotencyKey,
        },
        body: JSON.stringify(item.body || {}),
      });
      const status = typeof res?.status === 'number' ? res.status : 0;
      if (status >= 200 && status < 300) {
        succeeded += 1;
      } else if (status >= 400 && status < 500) {
        dropped += 1;
      } else {
        kept += 1;
        remaining.push({ ...item, attempts: (Number(item.attempts) || 0) + 1 });
      }
    } catch {
      kept += 1;
      remaining.push({ ...item, attempts: (Number(item.attempts) || 0) + 1 });
    }
  }

  // Re-read the live queue before writing back so items enqueued mid-flush are never lost,
  // and if the queue was explicitly wiped (e.g. revocation), never resurrect pre-wipe items.
  const currentClearGen = clearGenerationByKey.get(key) || 0;
  const liveQueue = readQueueByKey(storage, key);
  let merged;
  if (currentClearGen !== startClearGen) {
    merged = liveQueue;
  } else {
    const mergedById = new Set();
    merged = [];
    for (const item of remaining) {
      const iid = itemKeyId(item);
      if (iid) mergedById.add(iid);
      merged.push(item);
    }
    for (const liveItem of liveQueue) {
      const iid = itemKeyId(liveItem);
      if (iid && (processedIds.has(iid) || mergedById.has(iid))) continue;
      if (iid) mergedById.add(iid);
      merged.push(liveItem);
    }
  }

  const bounded = merged.length > MAX_TABLET_QUEUE_ITEMS
    ? merged.slice(merged.length - MAX_TABLET_QUEUE_ITEMS)
    : merged;
  writeQueueByKey(storage, key, bounded);
  return {
    flushed: succeeded,
    succeeded,
    dropped,
    kept,
    remaining: bounded.length,
  };
}

async function flushKey(storage, key, fetcher) {
  const existing = flushingKeys.get(key);
  if (existing) {
    // Serialize behind the in-flight flush and never replay actions already attempted by it.
    const seenIds = existing.attemptedIds;
    const chainedPromise = existing.promise
      .catch(() => null)
      .then(() => {
        const live = readQueueByKey(storage, key);
        const hasNewItems = live.some((item) => {
          const iid = itemKeyId(item);
          return !iid || !seenIds.has(iid);
        });
        if (!hasNewItems) {
          return { flushed: 0, succeeded: 0, dropped: 0, kept: 0, remaining: live.length };
        }
        const skipIds = new Set(seenIds);
        for (const item of live) {
          const iid = itemKeyId(item);
          if (iid) seenIds.add(iid);
        }
        return executeFlushPass(storage, key, fetcher, skipIds);
      });
    const entry = {
      promise: chainedPromise,
      attemptedIds: seenIds,
    };
    flushingKeys.set(key, entry);
    try {
      return await chainedPromise;
    } finally {
      if (flushingKeys.get(key) === entry) {
        flushingKeys.delete(key);
      }
    }
  }

  const initialQueue = readQueueByKey(storage, key);
  const attemptedIds = new Set(initialQueue.map(itemKeyId).filter(Boolean));
  const runPromise = executeFlushPass(storage, key, fetcher);
  const entry = {
    promise: runPromise,
    attemptedIds,
  };
  flushingKeys.set(key, entry);
  try {
    return await runPromise;
  } finally {
    if (flushingKeys.get(key) === entry) {
      flushingKeys.delete(key);
    }
  }
}

/**
 * Flush queued tablet mutations in FIFO order for ONE explicit `(venueId, tableNumber)` scope.
 * Never flushes across other venues or tables so one tablet can never replay another's queue.
 *
 * Supports both:
 *  - `flushTabletOfflineQueue(fetcher, { venueId, tableNumber })`
 *  - `flushTabletOfflineQueue(venueId, tableNumber, fetcher)`
 */
export async function flushTabletOfflineQueue(arg1, arg2, arg3) {
  const storage = getStorage();
  if (!storage) {
    return { flushed: 0, succeeded: 0, dropped: 0, kept: 0, remaining: 0 };
  }

  let fetcher = null;
  let scopedKey = null;

  if (typeof arg1 === 'function') {
    fetcher = arg1;
    if (arg2 && typeof arg2 === 'object' && hasExplicitScopeValue(arg2.venueId) && hasExplicitScopeValue(arg2.tableNumber)) {
      scopedKey = tabletOfflineQueueKey(arg2.venueId, arg2.tableNumber);
    }
  } else if (hasExplicitScopeValue(arg1) && hasExplicitScopeValue(arg2)) {
    scopedKey = tabletOfflineQueueKey(arg1, arg2);
    fetcher = typeof arg3 === 'function' ? arg3 : (typeof fetch === 'function' ? (...a) => fetch(...a) : null);
  }

  if (!scopedKey) {
    return { flushed: 0, succeeded: 0, dropped: 0, kept: 0, remaining: 0 };
  }

  if (typeof fetcher !== 'function') {
    return { flushed: 0, succeeded: 0, dropped: 0, kept: 0, remaining: readQueueByKey(storage, scopedKey).length };
  }

  return flushKey(storage, scopedKey, fetcher);
}
