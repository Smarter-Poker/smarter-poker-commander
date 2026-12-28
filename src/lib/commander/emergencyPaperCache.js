/**
 * Offline Emergency Paper Floor Sheet Snapshot Cache (Phase 5 - P5-20)
 *
 * Persists the latest signed Full-Room DR Snapshot to IndexedDB with automatic
 * fallback to `localStorage` so staff can print an emergency paper floor sheet
 * even when WAN/cloud connectivity is completely lost.
 */

const DB_NAME = 'commander_dr_snapshots_db';
const DB_VERSION = 1;
const STORE_NAME = 'room_snapshots';
const LS_PREFIX = 'commander_emergency_paper_snapshot_v1_';

function storageKeyForVenue(venueId) {
  return `${LS_PREFIX}${String(venueId || 'default')}`;
}

function openSnapshotDb(idbRef) {
  const idb = idbRef !== undefined
    ? idbRef
    : (typeof indexedDB !== 'undefined' ? indexedDB : null);
  if (!idb || typeof idb.open !== 'function') return Promise.resolve(null);

  return new Promise((resolve) => {
    try {
      const req = idb.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'venue_key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function resolveLocalStorage(storageRef) {
  if (storageRef !== undefined) return storageRef;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Saves a room snapshot to IndexedDB (when available) and `localStorage` fallback.
 */
export async function saveEmergencySnapshot(venueId, snapshot, { storage, idb } = {}) {
  if (!snapshot || typeof snapshot !== 'object') {
    return { saved: false, backend: 'none' };
  }
  const key = storageKeyForVenue(venueId);
  const record = {
    venue_key: key,
    venue_id: Number(venueId) || venueId,
    cached_at: new Date().toISOString(),
    snapshot,
  };

  let savedIdb = false;
  const db = await openSnapshotDb(idb);
  if (db) {
    savedIdb = await new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    try { db.close(); } catch { /* ignore */ }
  }

  let savedLs = false;
  const ls = resolveLocalStorage(storage);
  if (ls && typeof ls.setItem === 'function') {
    try {
      ls.setItem(key, JSON.stringify(record));
      savedLs = true;
    } catch {
      savedLs = false;
    }
  }

  return {
    saved: savedIdb || savedLs,
    backend: savedIdb ? 'indexeddb' : (savedLs ? 'localstorage' : 'none'),
    cached_at: record.cached_at,
  };
}

/**
 * Loads the latest cached room snapshot from IndexedDB or `localStorage`.
 */
export async function loadEmergencySnapshot(venueId, { storage, idb } = {}) {
  const key = storageKeyForVenue(venueId);
  const db = await openSnapshotDb(idb);
  if (db) {
    const record = await new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    try { db.close(); } catch { /* ignore */ }
    if (record?.snapshot) return record;
  }

  const ls = resolveLocalStorage(storage);
  if (ls && typeof ls.getItem === 'function') {
    try {
      const raw = ls.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.snapshot) return parsed;
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Clears cached room snapshot for a venue from IndexedDB and `localStorage`.
 */
export async function clearEmergencySnapshot(venueId, { storage, idb } = {}) {
  const key = storageKeyForVenue(venueId);
  const db = await openSnapshotDb(idb);
  if (db) {
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    try { db.close(); } catch { /* ignore */ }
  }

  const ls = resolveLocalStorage(storage);
  if (ls && typeof ls.removeItem === 'function') {
    try {
      ls.removeItem(key);
    } catch { /* ignore */ }
  }
  return { cleared: true };
}
