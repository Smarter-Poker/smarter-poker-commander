/**
 * Club Commander LocalStorage Offline Mutation Queue
 *
 * Persists failed or offline staff write operations locally (up to 50 items,
 * 24-hour TTL) and replays them sequentially when connectivity returns.
 * Safe in SSR and private-browsing environments where localStorage may throw.
 */
import { commanderFetch } from './commanderFetch';

export const STORAGE_KEY = 'commander_offline_write_queue';
export const OFFLINE_QUEUE_EVENT = 'commander-offline-queue-change';
export const MAX_QUEUE_ITEMS = 50;
export const QUEUE_TTL_MS = 24 * 60 * 60 * 1000;

let activeFlushPromise = null;

function generateActionId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `offline_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function dispatchQueueChange(detail) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    if (typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_EVENT, { detail }));
    }
  } catch {
    // ignore event dispatch errors in restricted environments
  }
}

function readRawQueue() {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeRawQueue(items) {
  if (typeof window === 'undefined') return false;
  try {
    const capped = Array.isArray(items) ? items.slice(-MAX_QUEUE_ITEMS) : [];
    if (capped.length === 0) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(capped));
    }
    return true;
  } catch {
    return false;
  }
}

function filterValidItems(items, now = Date.now()) {
  if (!Array.isArray(items)) return [];
  return items.filter((item) => {
    if (!item || typeof item !== 'object') return false;
    if (typeof item.url !== 'string' || !item.url.trim()) return false;
    const queuedAt = Number(item.queuedAt);
    if (!Number.isFinite(queuedAt)) return false;
    return now - queuedAt <= QUEUE_TTL_MS;
  });
}

/**
 * Returns all non-expired queued offline actions.
 * Prunes expired entries from localStorage if any were encountered.
 * @returns {Array<object>}
 */
export function getPendingOfflineActions() {
  if (typeof window === 'undefined') return [];
  const raw = readRawQueue();
  const valid = filterValidItems(raw).slice(-MAX_QUEUE_ITEMS);
  if (valid.length !== raw.length) {
    writeRawQueue(valid);
  }
  return valid;
}

/**
 * Appends an offline write action to the localStorage retry queue.
 * Enforces 24h TTL pruning and a maximum of 50 queued actions.
 * @param {{ url: string, method?: string, body?: any, headers?: Record<string, string>, label?: string }} action
 * @returns {object | null}
 */
export function enqueueOfflineAction({
  url,
  method = 'POST',
  body = null,
  headers = {},
  label = 'Queued Action',
} = {}) {
  if (typeof url !== 'string' || !url.trim()) return null;

  const item = {
    id: generateActionId(),
    url: url.trim(),
    method: String(method || 'POST').toUpperCase(),
    body: body === undefined ? null : body,
    headers: headers && typeof headers === 'object' ? { ...headers } : {},
    label: typeof label === 'string' && label.trim() ? label.trim() : 'Queued Action',
    queuedAt: Date.now(),
  };

  const existing = getPendingOfflineActions();
  const next = [...existing, item].slice(-MAX_QUEUE_ITEMS);
  writeRawQueue(next);
  dispatchQueueChange({ count: next.length, action: item });
  return item;
}

/**
 * Clears all queued offline actions from localStorage.
 */
export function clearOfflineQueue() {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore storage errors in private browsing
    }
  }
  dispatchQueueChange({ count: 0 });
}

function isPermanentClientError(status) {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Sequentially replays all pending queued actions using fetchImpl (defaults to commanderFetch).
 * - Removes items that succeed (2xx) or fail with permanent 4xx (except 408 / 429).
 * - Keeps items that fail with 5xx, 408, 429, or network errors for the next retry.
 * @param {typeof commanderFetch} [fetchImpl]
 * @returns {Promise<{ flushed: number, failed: number, remaining: number }>}
 */
export async function flushOfflineQueue(fetchImpl = commanderFetch) {
  if (activeFlushPromise) return activeFlushPromise;

  const runner = (async () => {
    const snapshot = getPendingOfflineActions();
    if (snapshot.length === 0) {
      return { flushed: 0, failed: 0, remaining: 0 };
    }

    const fetcher = typeof fetchImpl === 'function' ? fetchImpl : commanderFetch;
    const processedIds = new Set(snapshot.map((item) => item.id));
    const kept = [];
    let flushed = 0;
    let failed = 0;

    for (const item of snapshot) {
      const init = {
        method: item.method || 'POST',
        headers: item.headers && typeof item.headers === 'object' ? { ...item.headers } : {},
      };

      if (item.body !== null && item.body !== undefined) {
        init.body = typeof item.body === 'string' ? item.body : JSON.stringify(item.body);
      }

      try {
        const res = await fetcher(item.url, init);
        const status = Number(res?.status);
        const isSuccess = Boolean(res?.ok) || (status >= 200 && status < 300);

        if (isSuccess) {
          flushed += 1;
        } else if (isPermanentClientError(status)) {
          failed += 1;
        } else {
          failed += 1;
          kept.push(item);
        }
      } catch {
        failed += 1;
        kept.push(item);
      }
    }

    // Preserve any new actions enqueued while the flush was running
    const latest = getPendingOfflineActions();
    const newlyAdded = latest.filter((item) => !processedIds.has(item.id));
    const finalQueue = [...kept, ...newlyAdded].slice(-MAX_QUEUE_ITEMS);

    writeRawQueue(finalQueue);
    const result = { flushed, failed, remaining: finalQueue.length };
    dispatchQueueChange({ count: finalQueue.length, ...result });
    return result;
  })();

  activeFlushPromise = runner;
  try {
    return await runner;
  } finally {
    if (activeFlushPromise === runner) {
      activeFlushPromise = null;
    }
  }
}

const offlineQueue = {
  STORAGE_KEY,
  OFFLINE_QUEUE_EVENT,
  MAX_QUEUE_ITEMS,
  QUEUE_TTL_MS,
  enqueueOfflineAction,
  getPendingOfflineActions,
  flushOfflineQueue,
  clearOfflineQueue,
};

export default offlineQueue;
