/**
 * Lightweight Offline / Optimistic-Concurrency Conflict Event Bus
 *
 * Records HTTP `409 CONFLICT` items emitted by `resilientWrite.js` into an
 * in-memory store mirrored to `localStorage` so staff can review and resolve
 * stale edits (Keep Local / Force Retry, Accept Server, Dismiss) inside
 * `ConflictResolutionDrawer.jsx`.
 *
 * Zero Node built-ins (browser & test safe).
 */

export const CONFLICT_STORAGE_KEY = 'commander_conflict_bus_v1';
export const CONFLICT_EVENT = 'commander-conflict-bus-change';
const MAX_CONFLICTS = 50;

let _memoryStore = null;
const _listeners = new Set();

function makeConflictId() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return `cfl_${globalThis.crypto.randomUUID()}`;
  }
  return `cfl_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function readStorage() {
  if (_memoryStore !== null) return _memoryStore;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(CONFLICT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          _memoryStore = parsed;
          return _memoryStore;
        }
      }
    } catch {
      // ignore storage read error
    }
  }
  _memoryStore = [];
  return _memoryStore;
}

function persistAndNotify(nextList) {
  _memoryStore = nextList.slice(0, MAX_CONFLICTS);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(CONFLICT_STORAGE_KEY, JSON.stringify(_memoryStore));
    } catch {
      // ignore quota error
    }
  }
  const snapshot = _memoryStore.slice();
  for (const fn of _listeners) {
    try {
      fn(snapshot);
    } catch {
      // ignore listener errors
    }
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(CONFLICT_EVENT, { detail: { conflicts: snapshot } }));
    } catch {
      // ignore
    }
  }
  return snapshot;
}

export function listConflicts() {
  return readStorage().slice();
}

export function addConflict(record = {}) {
  const current = readStorage();
  const entry = {
    id: record.id || makeConflictId(),
    url: String(record.url || ''),
    method: String(record.method || 'POST').toUpperCase(),
    label: String(record.label || `${String(record.method || 'POST').toUpperCase()} ${String(record.url || '')}`).trim(),
    actionType: record.actionType || 'generic_mutation',
    entityKey: record.entityKey || null,
    localPayload: record.localPayload ?? null,
    serverState: record.serverState ?? null,
    error: String(record.error || 'Conflict: Record Was Updated By Another Device'),
    createdAt: record.createdAt || new Date().toISOString(),
  };

  // Deduplicate by entityKey + url if already present
  const filtered = entry.entityKey
    ? current.filter((c) => !(c.entityKey === entry.entityKey && c.url === entry.url))
    : current;

  persistAndNotify([entry, ...filtered]);
  return entry;
}

export function resolveConflict(id, resolution = 'dismissed') {
  if (!id) return false;
  const current = readStorage();
  const existed = current.some((c) => c.id === id);
  if (!existed) return false;
  const next = current.filter((c) => c.id !== id);
  persistAndNotify(next);
  return { resolved: true, id, resolution };
}

export function clearConflicts() {
  persistAndNotify([]);
}

export function subscribeConflicts(listener) {
  if (typeof listener !== 'function') return () => {};
  _listeners.add(listener);
  return () => {
    _listeners.delete(listener);
  };
}

export default {
  CONFLICT_STORAGE_KEY,
  CONFLICT_EVENT,
  addConflict,
  resolveConflict,
  listConflicts,
  clearConflicts,
  subscribeConflicts,
};
