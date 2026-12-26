/**
 * Offline Dealer-Tablet & Tournament-Director Mutation Outbox (Phase 2 — Item #9)
 *
 * Scoped, idempotent local outbox for:
 *  - Dealer-tablet time-collection, seat lifecycle (pause/resume/meal_break/move/unseat),
 *    and tournament bustout actions (`scopeKey: 'dealer:<tableNumber>'`).
 *  - Tournament Director player bustout / eliminate and re-entry / rebuy mutations
 *    (`scopeKey: 'td:<tournamentId>'`).
 *
 * Guarantees:
 *  1. Every queued mutation carries a stable `idempotency_key` sent via both
 *     `X-Idempotency-Key` header and `body.idempotency_key` (when body is an object).
 *  2. Exponential backoff (`baseMs * 2^attempts`, capped at `maxMs`) prevents
 *     reconnect thundering-herd retries when Wi-Fi flickers.
 *  3. Conflict-safe 409 skip: HTTP 409 conflicts (seat already occupied, player
 *     already eliminated, duplicate charge) are recorded in a bounded conflict
 *     receipt log and removed from the active queue so one stale tap never wedges
 *     subsequent floor operations.
 *  4. Per-scope in-flight mutex prevents concurrent duplicate replay across
 *     `online` events, visibility restores, and manual flush taps.
 */

export const OUTBOX_STORAGE_PREFIX = 'commander_tablet_td_outbox_v1_';
export const OUTBOX_CONFLICTS_PREFIX = 'commander_tablet_td_outbox_conflicts_v1_';
export const OUTBOX_CHANGE_EVENT = 'commander-tablet-td-outbox-change';
export const MAX_OUTBOX_ITEMS = 60;
export const MAX_CONFLICT_LOG_ITEMS = 25;
export const DEFAULT_BASE_BACKOFF_MS = 1500;
export const DEFAULT_MAX_BACKOFF_MS = 60000;

const activeFlushes = new Map();

function resolveStorage(customStorage = null) {
  if (customStorage && typeof customStorage.getItem === 'function') return customStorage;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return null;
}

export function isAllowedOutboxEndpoint(url) {
  const clean = String(url || '').trim();
  if (!clean.startsWith('/api/commander/')) return false;
  if (clean.includes('..') || clean.includes('\\') || /[\r\n]/.test(clean)) return false;
  return true;
}

export function buildOutboxStorageKey(venueId, scopeKey) {
  const v = String(venueId ?? '').trim() || 'default';
  const s = String(scopeKey ?? '').trim() || 'global';
  return `${OUTBOX_STORAGE_PREFIX}${v}__${s}`;
}

export function buildOutboxConflictsKey(venueId, scopeKey) {
  const v = String(venueId ?? '').trim() || 'default';
  const s = String(scopeKey ?? '').trim() || 'global';
  return `${OUTBOX_CONFLICTS_PREFIX}${v}__${s}`;
}

export function generateOutboxIdempotencyKey(prefix = 'outbox') {
  const cleanPrefix = String(prefix || 'outbox').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'outbox';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${cleanPrefix}_${crypto.randomUUID()}`;
    }
  } catch {
    /* fallback below */
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${cleanPrefix}_${hex}`;
}

export function computeOutboxBackoffMs(
  attempts,
  { baseMs = DEFAULT_BASE_BACKOFF_MS, maxMs = DEFAULT_MAX_BACKOFF_MS } = {},
) {
  const exp = Math.max(0, Math.min(10, Number(attempts) || 0));
  const delay = baseMs * (2 ** exp);
  return Math.min(maxMs, Math.max(baseMs, Math.round(delay)));
}

function readJsonList(storage, key) {
  if (!storage || !key) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => x && typeof x === 'object') : [];
  } catch {
    return [];
  }
}

function writeJsonList(storage, key, list, maxItems, notifyDetail = null) {
  if (!storage || !key) return;
  try {
    if (!Array.isArray(list) || list.length === 0) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(list.slice(-maxItems)));
    }
  } catch {
    /* ignore storage quota failure */
  }
  if (notifyDetail && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(OUTBOX_CHANGE_EVENT, { detail: notifyDetail }));
    } catch {
      /* ignore */
    }
  }
}

export function listOutboxMutations(venueId, scopeKey, { storage: customStorage = null } = {}) {
  const storage = resolveStorage(customStorage);
  if (!storage || !venueId || !scopeKey) return [];
  return readJsonList(storage, buildOutboxStorageKey(venueId, scopeKey));
}

export function listOutboxSkippedConflicts(venueId, scopeKey, { storage: customStorage = null } = {}) {
  const storage = resolveStorage(customStorage);
  if (!storage || !venueId || !scopeKey) return [];
  return readJsonList(storage, buildOutboxConflictsKey(venueId, scopeKey));
}

export function clearOutboxScope(venueId, scopeKey, { storage: customStorage = null } = {}) {
  const storage = resolveStorage(customStorage);
  if (!storage || !venueId || !scopeKey) return 0;
  const key = buildOutboxStorageKey(venueId, scopeKey);
  const existing = readJsonList(storage, key);
  writeJsonList(storage, key, [], MAX_OUTBOX_ITEMS, {
    venueId: String(venueId),
    scopeKey: String(scopeKey),
    count: 0,
  });
  return existing.length;
}

export function isOfflineOrTransientOutboxFailure(error, response = null) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (response && typeof response.status === 'number') {
    return response.status === 0 || response.status === 408 || response.status === 429 || response.status >= 500;
  }
  if (!error) return false;
  if (error?.name === 'AbortError') return false;
  return true;
}

export function enqueueOutboxMutation(
  venueId,
  scopeKey,
  mutation = {},
  { storage: customStorage = null, nowMs = Date.now() } = {},
) {
  const storage = resolveStorage(customStorage);
  if (!storage || !venueId || !scopeKey || !isAllowedOutboxEndpoint(mutation?.url)) {
    return { queued: false, item: null, count: 0, deduplicated: false };
  }

  const key = buildOutboxStorageKey(venueId, scopeKey);
  const list = readJsonList(storage, key);
  const actionType = String(mutation.actionType || 'mutation').trim();
  const idempotencyKey = String(
    mutation.idempotency_key || mutation.idempotencyKey || generateOutboxIdempotencyKey(actionType),
  );
  const dedupeKey = String(
    mutation.dedupeKey || `${actionType}:${mutation.url}:${mutation.entityId || idempotencyKey}`,
  );

  const rawBody = mutation.body && typeof mutation.body === 'object' && !Array.isArray(mutation.body)
    ? { ...mutation.body }
    : {};
  if (!rawBody.idempotency_key) {
    rawBody.idempotency_key = idempotencyKey;
  }

  const existingIdx = list.findIndex(
    (item) => item.idempotency_key === idempotencyKey || item.dedupeKey === dedupeKey,
  );
  if (existingIdx >= 0) {
    const existing = list[existingIdx];
    const merged = {
      ...existing,
      body: { ...rawBody, idempotency_key: existing.idempotency_key },
      label: mutation.label || existing.label || actionType,
      updatedAt: nowMs,
    };
    const nextList = [...list];
    nextList[existingIdx] = merged;
    writeJsonList(storage, key, nextList, MAX_OUTBOX_ITEMS, {
      venueId: String(venueId),
      scopeKey: String(scopeKey),
      count: nextList.length,
    });
    return { queued: true, item: merged, count: nextList.length, deduplicated: true };
  }

  const item = {
    id: idempotencyKey,
    idempotency_key: idempotencyKey,
    dedupeKey,
    actionType,
    entityId: mutation.entityId ? String(mutation.entityId) : null,
    label: String(mutation.label || actionType),
    url: String(mutation.url).trim(),
    method: String(mutation.method || 'POST').toUpperCase(),
    body: rawBody,
    attempts: 0,
    nextRetryAt: 0,
    lastStatus: null,
    lastError: null,
    createdAt: nowMs,
    updatedAt: nowMs,
  };

  const nextList = [...list, item].slice(-MAX_OUTBOX_ITEMS);
  writeJsonList(storage, key, nextList, MAX_OUTBOX_ITEMS, {
    venueId: String(venueId),
    scopeKey: String(scopeKey),
    count: nextList.length,
  });
  return { queued: true, item, count: nextList.length, deduplicated: false };
}

/**
 * Flush due mutations for `(venueId, scopeKey)`.
 * - 2xx -> succeeded (removed)
 * - 409 -> conflict-safe skip (recorded in skippedConflicts log & removed so queue never wedges)
 * - Other 4xx (except 408 / 429) -> permanent client refusal (dropped)
 * - 408 / 429 / 5xx / network throw -> retained with exponential backoff (`nextRetryAt`)
 */
export async function flushOutboxMutations(
  venueId,
  scopeKey,
  fetcher,
  {
    storage: customStorage = null,
    nowMs = Date.now(),
    ignoreBackoff = false,
    baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
    maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
  } = {},
) {
  const storage = resolveStorage(customStorage);
  if (!storage || !venueId || !scopeKey || typeof fetcher !== 'function') {
    return { succeeded: 0, skippedConflicts: 0, dropped: 0, retried: 0, remaining: 0 };
  }

  const key = buildOutboxStorageKey(venueId, scopeKey);
  if (activeFlushes.has(key)) {
    return activeFlushes.get(key);
  }

  const runPromise = (async () => {
    const queue = readJsonList(storage, key);
    if (queue.length === 0) {
      return { succeeded: 0, skippedConflicts: 0, dropped: 0, retried: 0, remaining: 0 };
    }

    const conflictsKey = buildOutboxConflictsKey(venueId, scopeKey);
    const conflictsLog = readJsonList(storage, conflictsKey);
    let conflictsChanged = false;

    const kept = [];
    const processedIds = new Set();
    let succeeded = 0;
    let skippedConflicts = 0;
    let dropped = 0;
    let retried = 0;

    for (const item of queue) {
      const itemId = String(item.id || item.idempotency_key || '');
      if (itemId) processedIds.add(itemId);

      if (!isAllowedOutboxEndpoint(item.url)) {
        dropped += 1;
        continue;
      }

      if (!ignoreBackoff && Number(item.nextRetryAt) > nowMs) {
        kept.push(item);
        continue;
      }

      try {
        const res = await fetcher(item.url, {
          method: item.method || 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': item.idempotency_key,
          },
          body: JSON.stringify(item.body || {}),
        });
        const status = typeof res?.status === 'number' ? res.status : 0;

        if (status >= 200 && status < 300) {
          succeeded += 1;
        } else if (status === 409) {
          skippedConflicts += 1;
          conflictsChanged = true;
          conflictsLog.push({
            idempotency_key: item.idempotency_key,
            actionType: item.actionType,
            label: item.label,
            url: item.url,
            status: 409,
            skippedAt: nowMs,
          });
        } else if (status === 408 || status === 429 || status >= 500 || status === 0) {
          retried += 1;
          const nextAttempts = (Number(item.attempts) || 0) + 1;
          const backoffMs = computeOutboxBackoffMs(nextAttempts, {
            baseMs: baseBackoffMs,
            maxMs: maxBackoffMs,
          });
          kept.push({
            ...item,
            attempts: nextAttempts,
            lastStatus: status,
            nextRetryAt: nowMs + backoffMs,
            updatedAt: nowMs,
          });
        } else {
          dropped += 1;
        }
      } catch (err) {
        retried += 1;
        const nextAttempts = (Number(item.attempts) || 0) + 1;
        const backoffMs = computeOutboxBackoffMs(nextAttempts, {
          baseMs: baseBackoffMs,
          maxMs: maxBackoffMs,
        });
        kept.push({
          ...item,
          attempts: nextAttempts,
          lastError: err?.message || 'Network Error',
          nextRetryAt: nowMs + backoffMs,
          updatedAt: nowMs,
        });
      }
    }

    if (conflictsChanged) {
      writeJsonList(storage, conflictsKey, conflictsLog, MAX_CONFLICT_LOG_ITEMS);
    }

    const liveAfter = readJsonList(storage, key);
    const merged = [...kept];
    for (const liveItem of liveAfter) {
      const lid = String(liveItem.id || liveItem.idempotency_key || '');
      if (lid && processedIds.has(lid)) continue;
      merged.push(liveItem);
    }

    writeJsonList(storage, key, merged, MAX_OUTBOX_ITEMS, {
      venueId: String(venueId),
      scopeKey: String(scopeKey),
      count: merged.length,
    });

    return {
      succeeded,
      skippedConflicts,
      dropped,
      retried,
      remaining: merged.length,
    };
  })();

  activeFlushes.set(key, runPromise);
  try {
    return await runPromise;
  } finally {
    if (activeFlushes.get(key) === runPromise) {
      activeFlushes.delete(key);
    }
  }
}

/**
 * Execute a mutation immediately when online, or queue it into the scoped outbox
 * when offline or when a transient network / 5xx error occurs.
 */
export async function dispatchOrQueueOutboxMutation({
  venueId,
  scopeKey,
  fetcher,
  mutation,
  storage = null,
}) {
  const actionType = String(mutation?.actionType || 'mutation');
  const idempotencyKey = String(
    mutation?.idempotency_key || mutation?.idempotencyKey || generateOutboxIdempotencyKey(actionType),
  );
  const body = mutation?.body && typeof mutation.body === 'object' && !Array.isArray(mutation.body)
    ? { ...mutation.body, idempotency_key: idempotencyKey }
    : { idempotency_key: idempotencyKey };

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const queued = enqueueOutboxMutation(
      venueId,
      scopeKey,
      { ...mutation, body, idempotency_key: idempotencyKey },
      { storage },
    );
    return { mode: 'queued', ok: queued.queued, queued: queued.item, response: null };
  }

  try {
    const res = await fetcher(mutation.url, {
      method: mutation.method || 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(body),
    });
    if (isOfflineOrTransientOutboxFailure(null, res)) {
      const queued = enqueueOutboxMutation(
        venueId,
        scopeKey,
        { ...mutation, body, idempotency_key: idempotencyKey },
        { storage },
      );
      return { mode: 'queued', ok: queued.queued, queued: queued.item, response: res };
    }
    return { mode: 'live', ok: Boolean(res?.ok), queued: null, response: res };
  } catch (err) {
    if (isOfflineOrTransientOutboxFailure(err, null)) {
      const queued = enqueueOutboxMutation(
        venueId,
        scopeKey,
        { ...mutation, body, idempotency_key: idempotencyKey },
        { storage },
      );
      return { mode: 'queued', ok: queued.queued, queued: queued.item, response: null };
    }
    throw err;
  }
}

/**
 * Subscribe to browser `online` events and periodic backoff ticks to auto-flush
 * pending outbox mutations on reconnect. Returns an unsubscribe cleanup function.
 */
export function attachOutboxAutoFlush({
  venueId,
  scopeKey,
  fetcher,
  onFlushed = null,
  pollMs = 10000,
  storage = null,
} = {}) {
  if (typeof window === 'undefined' || !venueId || !scopeKey || typeof fetcher !== 'function') {
    return () => {};
  }

  let disposed = false;
  const triggerFlush = (ignoreBackoff = false) => {
    if (disposed) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const pending = listOutboxMutations(venueId, scopeKey, { storage });
    if (pending.length === 0) return;
    flushOutboxMutations(venueId, scopeKey, fetcher, { storage, ignoreBackoff })
      .then((summary) => {
        if (!disposed && typeof onFlushed === 'function' && (summary.succeeded > 0 || summary.skippedConflicts > 0)) {
          onFlushed(summary);
        }
      })
      .catch(() => {});
  };

  const handleOnline = () => triggerFlush(true);
  window.addEventListener('online', handleOnline);
  const intervalId = pollMs > 0 ? setInterval(() => triggerFlush(false), pollMs) : null;

  return () => {
    disposed = true;
    window.removeEventListener('online', handleOnline);
    if (intervalId) clearInterval(intervalId);
  };
}
