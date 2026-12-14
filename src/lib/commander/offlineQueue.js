/**
 * Club Commander Local-First Offline Mutation Queue (IndexedDB + LocalStorage Fallback)
 *
 * Persists failed or offline staff write operations locally (up to 50 items,
 * 24-hour TTL) and replays them sequentially when connectivity returns.
 * Includes an IndexedDB storage adapter (`commander_offline_v1` / `mutation_queue`)
 * with seamless `localStorage` and memory fallback for SSR, Node, and private browsing,
 * plus deterministic timestamp/idempotency conflict reconciliation.
 */
import { commanderFetch } from './commanderFetch';
import { offlineWriteContext } from './offlineContext';

export const STORAGE_KEY = 'commander_offline_write_queue';
export const OFFLINE_QUEUE_EVENT = 'commander-offline-queue-change';
export const MAX_QUEUE_ITEMS = 50;
export const QUEUE_TTL_MS = 24 * 60 * 60 * 1000;

export const IDB_DB_NAME = 'commander_offline_v1';
export const IDB_STORE_NAME = 'mutation_queue';
export const IDB_DB_VERSION = 1;
export const IDB_FALLBACK_KEY = 'commander_offline_idb_queue';

export const ADDITIVE_OFFLINE_ACTIONS = Object.freeze([
  'waitlist_join',
  'chip_fill_log',
  'comp_accrual',
  'audit_log',
  'floor_call_create',
]);

export const OFFLINE_ACTION_ROUTE_MAP = Object.freeze({
  waitlist_join: '/api/commander/waitlist',
  cashier_tx: '/api/commander/cashier',
  chip_fill_log: '/api/commander/cashier/fills',
  floor_call: '/api/commander/floor-calls',
  table_change: '/api/commander/waitlist/table-changes',
  table_concierge: '/api/commander/player/table-concierge',
  house_rules: '/api/commander/tables/house-rules',
  dealer_hand_count: '/api/commander/dealer/hand-count',
  dealer_unseat: '/api/commander/dealer/player-unseat',
  service_request: '/api/commander/services/request',
  // Desk Keeps Working When The Internet Drops (2026-12-13, offlineDesk.js).
  member_checkin: '/api/commander/members/checkin',
  member_enroll: '/api/commander/members/enroll',
  membership_renew: '/api/commander/cashier/membership',
});

export function resolveOfflineActionUrl(actionType, explicitUrl = '') {
  const trimmedUrl = typeof explicitUrl === 'string' ? explicitUrl.trim() : '';
  if (trimmedUrl.startsWith('/api/')) {
    return trimmedUrl;
  }
  const normalizedAction = typeof actionType === 'string' ? actionType.trim().toLowerCase() : '';
  if (normalizedAction && Object.prototype.hasOwnProperty.call(OFFLINE_ACTION_ROUTE_MAP, normalizedAction)) {
    return OFFLINE_ACTION_ROUTE_MAP[normalizedAction];
  }
  return null;
}

const ADDITIVE_ACTION_SET = new Set(ADDITIVE_OFFLINE_ACTIONS);

let activeFlushPromise = null;

// ── Credentials are never written to device storage (2026-12-13) ──
// PINs and signed PIN overrides for a queued item live in this tab's memory
// only, bound to the staff session that queued them. After a reload the item
// is held as Needs Attention until staff enter the PIN again.
const SENSITIVE_HEADERS = new Set(['authorization', 'cookie', 'x-staff-session', 'x-staff-override', 'x-approver-pin', 'x-approver-qr', 'x-csrf-token']);
const SENSITIVE_BODY = new Set(['override_staff_session', 'staff_pin', 'approver_pin', 'owner_pin', 'pin_code', 'second_staff_pin', 'dual_custody_pin']);
const memorySecrets = new Map();
export function rememberQueueSecret(id, secret) {
  if (!id || !secret) return;
  memorySecrets.set(id, { ...secret, context: offlineWriteContext() });
}
export function readQueueSecret(id) {
  const s = memorySecrets.get(id);
  if (!s) return null;
  if (s.context !== offlineWriteContext()) { memorySecrets.delete(id); return null; }
  return s;
}
export function forgetQueueSecret(id) { memorySecrets.delete(id); }
export function clearQueueSecrets() { memorySecrets.clear(); }

// Items kept in the queue that staff must act on (PIN, sign-in). Memory only:
// the next replay attempt works them out again.
const holds = new Map();

function stripCredentials(id, headers, body) {
  const safeHeaders = {};
  let override = null;
  for (const [k, v] of Object.entries(headers || {})) {
    if (!SENSITIVE_HEADERS.has(String(k).toLowerCase())) { safeHeaders[k] = v; continue; }
    if (String(k).toLowerCase() === 'x-staff-override') {
      try { override = JSON.parse(v); } catch { /* unreadable override is dropped */ }
    }
  }
  let safeBody = body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    safeBody = {};
    for (const [k, v] of Object.entries(body)) {
      if (SENSITIVE_BODY.has(k)) {
        if (k === 'override_staff_session' && v && typeof v === 'object' && !override) override = v;
        continue;
      }
      safeBody[k] = v;
    }
  }
  const stripped = JSON.stringify(safeHeaders) !== JSON.stringify(headers || {}) || safeBody !== body && JSON.stringify(safeBody) !== JSON.stringify(body);
  if (override?.sig) rememberQueueSecret(id, { override });
  return { headers: safeHeaders, body: safeBody, needsOverride: Boolean(stripped && override?.sig) };
}

// Capture identity before a write starts. A late network failure can arrive
// after the operator has already moved to another room. Lives in
// offlineContext.js so resilientWrite can read it without loading this queue.
export { offlineWriteContext };

// Keep only the action category and timing in receipts. Request bodies and
// credentials belong to the pending request and are never copied to history.
function safeReceipt(item, outcome) {
  const category = String(item.url || '').split('?')[0].match(/\/api\/(?:commander\/)?([a-z-]+)(?:\/|$)/)?.[1];
  return { id: item.id, category: category || 'Action', queuedAt: item.queuedAt, outcome };
}

const receiptKey = (context) => 'commander_offline_receipts:' + context;
function readReceipts(context) {
  try {
    const values = JSON.parse(window.localStorage.getItem(receiptKey(context)) || '[]');
    return Array.isArray(values) ? values : [];
  } catch { return []; }
}
function recordOutcome(item, outcome, reason = null) {
  if (!item.staff_context) return;
  const receipt = { ...safeReceipt(item, outcome), resolvedAt: Date.now() };
  if (reason) {
    // A refused replay is never dropped silently: it stays listed as Needs
    // Attention, with what happened, until staff dismiss it.
    receipt.attention = true;
    receipt.reason = String(reason).slice(0, 200);
  }
  if (item.desk && item.label) receipt.label = String(item.label).slice(0, 80);
  try {
    const history = readReceipts(item.staff_context).filter(row => row.id !== item.id);
    window.localStorage.setItem(receiptKey(item.staff_context), JSON.stringify([receipt, ...history].slice(0, MAX_QUEUE_ITEMS)));
  } catch { /* Replay can still finish if device storage is unavailable. */ }
}

export async function currentClubOfflineActions() {
  const context = offlineWriteContext();
  if (!context) return [];
  const pending = [...await listIdbMutations(), ...getPendingOfflineActions()];
  if (offlineWriteContext() !== context) return [];
  const rows = new Map();
  for (const item of pending) {
    if (!canReplayHere(item)) continue;
    const row = safeReceipt(item, 'Pending');
    if (item.desk && item.label) row.label = String(item.label).slice(0, 80);
    const hold = holds.get(item.id);
    if (hold) Object.assign(row, { attention: true, hold: hold.hold, reason: hold.reason });
    rows.set(item.id, row);
  }
  for (const receipt of readReceipts(context)) {
    if (!rows.has(receipt.id)) rows.set(receipt.id, receipt);
  }
  return [...rows.values()].sort((a,b) => (b.resolvedAt || b.queuedAt) - (a.resolvedAt || a.queuedAt));
}

/** Staff acknowledge a Needs Attention receipt (the action was already refused by the server). */
export function dismissOfflineReceipt(id) {
  const context = offlineWriteContext();
  if (!context || !id) return;
  try {
    const next = readReceipts(context).filter((row) => row.id !== id);
    window.localStorage.setItem(receiptKey(context), JSON.stringify(next));
  } catch { /* storage unavailable */ }
  dispatchQueueChange({ dismissedId: id });
}

/** Staff discard a held queued item on purpose; it is recorded, never silent. */
export async function discardOfflineItem(id) {
  const items = await listIdbMutations();
  const item = items.find((row) => row.id === id);
  if (!item || !canReplayHere(item)) return false;
  recordOutcome(item, 'Discarded By Staff');
  holds.delete(id);
  await removeIdbMutation(id);
  return true;
}

function canReplayHere(item) {
  const active = offlineWriteContext();
  if (item.staff_context !== undefined) return item.staff_context === active;
  // Older queues carry no captured operator. Only replay when the original
  // request itself identifies the signed operator and room.
  const header = Object.entries(item.headers || {}).find(([key]) => key.toLowerCase() === 'x-staff-session');
  try {
    const staff = JSON.parse(header?.[1]);
    return staff.venue_id != null && JSON.stringify([String(staff.venue_id), staff.user_id, staff.id, staff.role]) === active;
  } catch { return false; }
}
let memoryIdbFallback = [];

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

function toEpochMs(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  const numeric = Number(value);
  if (Number.isFinite(numeric) && String(value).trim() !== '') {
    return numeric;
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function getIndexedDbGlobal() {
  if (typeof window !== 'undefined' && window.indexedDB && typeof window.indexedDB.open === 'function') {
    return window.indexedDB;
  }
  if (typeof globalThis !== 'undefined' && globalThis.indexedDB && typeof globalThis.indexedDB.open === 'function') {
    return globalThis.indexedDB;
  }
  return null;
}

function hasLocalStorageSafe() {
  try {
    return typeof window !== 'undefined' && Boolean(window.localStorage) && typeof window.localStorage.getItem === 'function';
  } catch {
    return false;
  }
}

function openOfflineDatabase() {
  const idb = getIndexedDbGlobal();
  if (!idb) return Promise.resolve(null);

  return new Promise((resolve) => {
    try {
      const request = idb.open(IDB_DB_NAME, IDB_DB_VERSION);
      request.onupgradeneeded = (event) => {
        const db = event?.target?.result;
        if (db && !db.objectStoreNames.contains(IDB_STORE_NAME)) {
          const store = db.createObjectStore(IDB_STORE_NAME, { keyPath: 'id' });
          if (typeof store.createIndex === 'function') {
            store.createIndex('queuedAt', 'queuedAt', { unique: false });
            store.createIndex('idempotency_key', 'idempotency_key', { unique: false });
          }
        }
      };
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readFallbackIdbStore() {
  if (hasLocalStorageSafe()) {
    try {
      const raw = window.localStorage.getItem(IDB_FALLBACK_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [...memoryIdbFallback];
    }
  }
  return [...memoryIdbFallback];
}

function writeFallbackIdbStore(items) {
  const capped = Array.isArray(items) ? items.slice(-MAX_QUEUE_ITEMS) : [];
  memoryIdbFallback = capped;
  if (hasLocalStorageSafe()) {
    try {
      if (capped.length === 0) {
        window.localStorage.removeItem(IDB_FALLBACK_KEY);
      } else {
        window.localStorage.setItem(IDB_FALLBACK_KEY, JSON.stringify(capped));
      }
      return true;
    } catch {
      return false;
    }
  }
  return true;
}

function filterValidIdbMutations(items, now = Date.now()) {
  if (!Array.isArray(items)) return [];
  return items.filter((item) => {
    if (!item || typeof item !== 'object') return false;
    if (typeof item.id !== 'string' || !item.id.trim()) return false;
    const queuedAt = toEpochMs(item.queuedAt ?? item.client_timestamp);
    if (queuedAt === null) return false;
    return now - queuedAt <= QUEUE_TTL_MS;
  });
}

function normalizeIdbMutation(input = {}) {
  if (!input || typeof input !== 'object') return null;
  const url = typeof input.url === 'string' ? input.url.trim() : '';
  const actionType = typeof input.action_type === 'string'
    ? input.action_type.trim()
    : (typeof input.action === 'string' ? input.action.trim() : '');

  const resolvedUrl = resolveOfflineActionUrl(actionType, url);
  if (!resolvedUrl) return null;

  const now = Date.now();
  const queuedAt = toEpochMs(input.queuedAt) ?? now;
  const clientTimestamp = input.client_timestamp ?? input.clientTimestamp ?? new Date(queuedAt).toISOString();
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : generateActionId();
  const idempotencyKey = typeof input.idempotency_key === 'string' && input.idempotency_key.trim()
    ? input.idempotency_key.trim()
    : (typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim()
      ? input.idempotencyKey.trim()
      : id);

  const safe = stripCredentials(
    id,
    input.headers && typeof input.headers === 'object' ? { ...input.headers } : {},
    input.body === undefined ? null : input.body,
  );
  let desk = input.desk && typeof input.desk === 'object'
    ? { kind: String(input.desk.kind || actionType), sealed: Boolean(input.desk.sealed), secret: input.desk.secret || null }
    : null;
  if (!desk && safe.needsOverride) desk = { kind: actionType || 'generic_mutation', sealed: false, secret: 'override' };

  return {
    id,
    staff_context: input.staff_context ?? offlineWriteContext(),
    idempotency_key: idempotencyKey,
    url: resolvedUrl,
    method: String(input.method || 'POST').toUpperCase(),
    body: safe.body,
    headers: safe.headers,
    desk,
    label: typeof input.label === 'string' && input.label.trim() ? input.label.trim() : 'Queued Mutation',
    action_type: actionType || 'generic_mutation',
    entity_key: input.entity_key || input.entityKey || input.entity_id || input.entityId || null,
    client_timestamp: clientTimestamp,
    queuedAt,
    is_additive: Boolean(input.is_additive || ADDITIVE_ACTION_SET.has(actionType)),
  };
}

/**
 * Persists an offline mutation into IndexedDB (`commander_offline_v1` -> `mutation_queue`),
 * falling back seamlessly to localStorage or memory when IndexedDB is unavailable.
 * Safe in SSR / Node / private browsing environments.
 * @param {object} mutation
 * @returns {Promise<object | null>}
 */
export async function enqueueIdbMutation(mutation = {}) {
  const normalized = normalizeIdbMutation(mutation);
  if (!normalized) return null;

  const db = await openOfflineDatabase();
  if (db) {
    try {
      const saved = await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(IDB_STORE_NAME);
        store.put(normalized);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      });
      try { db.close(); } catch { /* ignore */ }
      if (saved) {
        const record = { ...normalized, storage: 'indexeddb' };
        dispatchQueueChange({ storage: 'indexeddb', action: record });
        return record;
      }
    } catch {
      try { db.close(); } catch { /* ignore */ }
    }
  }

  // Fallback to localStorage / memory
  const existing = filterValidIdbMutations(readFallbackIdbStore());
  const deduped = existing.filter((m) => m.id !== normalized.id);
  const next = [...deduped, normalized].slice(-MAX_QUEUE_ITEMS);
  writeFallbackIdbStore(next);
  const storage = hasLocalStorageSafe() ? 'localStorage' : 'memory';
  const record = { ...normalized, storage };
  dispatchQueueChange({ count: next.length, storage, action: record });
  return record;
}

/**
 * Lists all non-expired mutations stored in the IndexedDB queue (or fallback store),
 * ordered chronologically by `queuedAt`. Safe when `window` / `indexedDB` is undefined.
 * @returns {Promise<Array<object>>}
 */
export async function listIdbMutations() {
  const now = Date.now();
  const db = await openOfflineDatabase();

  if (db) {
    try {
      const all = await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE_NAME, 'readonly');
        const store = tx.objectStore(IDB_STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve(null);
      });
      try { db.close(); } catch { /* ignore */ }

      if (Array.isArray(all)) {
        const valid = filterValidIdbMutations(all, now)
          .sort((a, b) => (Number(a.queuedAt) || 0) - (Number(b.queuedAt) || 0))
          .slice(-MAX_QUEUE_ITEMS);
        return valid;
      }
    } catch {
      try { db.close(); } catch { /* ignore */ }
    }
  }

  const raw = readFallbackIdbStore();
  const valid = filterValidIdbMutations(raw, now)
    .sort((a, b) => (Number(a.queuedAt) || 0) - (Number(b.queuedAt) || 0))
    .slice(-MAX_QUEUE_ITEMS);
  if (valid.length !== raw.length) {
    writeFallbackIdbStore(valid);
  }
  return valid;
}

/**
 * Removes a single queued mutation by ID from IndexedDB (and fallback storage).
 * Safe when `window` / `indexedDB` is undefined.
 * @param {string} id
 * @returns {Promise<{ removed: boolean, id: string | null }>}
 */
export async function removeIdbMutation(id) {
  if (typeof id !== 'string' || !id.trim()) {
    return { removed: false, id: null };
  }
  const targetId = id.trim();
  let removedFromIdb = false;

  const db = await openOfflineDatabase();
  if (db) {
    try {
      removedFromIdb = await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(IDB_STORE_NAME);
        store.delete(targetId);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      });
      try { db.close(); } catch { /* ignore */ }
    } catch {
      try { db.close(); } catch { /* ignore */ }
    }
  }

  const existing = readFallbackIdbStore();
  const next = existing.filter((m) => m?.id !== targetId);
  const removedFromFallback = next.length !== existing.length;
  if (removedFromFallback) {
    writeFallbackIdbStore(next);
  }

  const removed = removedFromIdb || removedFromFallback;
  forgetQueueSecret(targetId);
  holds.delete(targetId);
  if (removed) {
    dispatchQueueChange({ removedId: targetId });
  }
  return { removed, id: targetId };
}

/**
 * Returns live diagnostics for the offline queue across IndexedDB and localStorage.
 * Safe in SSR / Node environments where `window` and `indexedDB` are undefined.
 * @returns {Promise<object>}
 */
export async function getOfflineQueueStats() {
  const idbGlobal = getIndexedDbGlobal();
  const idbAvailable = Boolean(idbGlobal);
  const localStorageAvailable = hasLocalStorageSafe();
  const localItems = getPendingOfflineActions();
  const idbItems = await listIdbMutations();

  let storageEngine = 'memory';
  if (idbAvailable) storageEngine = 'indexeddb';
  else if (localStorageAvailable) storageEngine = 'localStorage';

  const combinedTimestamps = [...localItems, ...idbItems]
    .map((item) => toEpochMs(item?.queuedAt ?? item?.client_timestamp))
    .filter((ts) => ts !== null);

  const oldestQueuedAt = combinedTimestamps.length > 0 ? Math.min(...combinedTimestamps) : null;

  return {
    dbName: IDB_DB_NAME,
    storeName: IDB_STORE_NAME,
    storageEngine,
    idbAvailable,
    localStorageAvailable,
    idbCount: idbItems.length,
    localStorageCount: localItems.length,
    pendingCount: Math.max(idbItems.length, localItems.length),
    oldestQueuedAt,
    maxItems: MAX_QUEUE_ITEMS,
    ttlMs: QUEUE_TTL_MS,
  };
}

/**
 * Pure deterministic conflict-reconciliation engine for offline mutations.
 * Compares each queued mutation's `client_timestamp` against the matching server
 * entity's `server_updated_at`:
 *  - Deduplicates identical `idempotency_key` values -> `'duplicate_skipped'`
 *  - Marks `'apply'` if no newer server edit exists OR the action is additive/idempotent
 *    (e.g. `waitlist_join`, `chip_fill_log`)
 *  - Marks `'conflict_server_newer'` if `server_updated_at > client_timestamp` on a mutable
 *    entity field, returning clear conflict metadata so UI never silently overwrites newer server truth.
 *
 * @param {Array<object>} [localMutations]
 * @param {Record<string, object | string | number>} [serverSnapshots]
 * @returns {{
 *   decisions: Array<object>,
 *   toApply: Array<object>,
 *   conflicts: Array<object>,
 *   duplicatesSkipped: Array<object>,
 *   summary: { total: number, applyCount: number, conflictCount: number, duplicateCount: number }
 * }}
 */
export function reconcileOfflineMutations(localMutations = [], serverSnapshots = {}) {
  const list = Array.isArray(localMutations) ? localMutations : [];
  const snapshots = serverSnapshots && typeof serverSnapshots === 'object' ? serverSnapshots : {};

  const seenIdempotencyKeys = new Set();
  const decisions = [];
  const toApply = [];
  const conflicts = [];
  const duplicatesSkipped = [];

  for (const mutation of list) {
    if (!mutation || typeof mutation !== 'object') continue;

    const idempotencyKey = typeof mutation.idempotency_key === 'string' && mutation.idempotency_key.trim()
      ? mutation.idempotency_key.trim()
      : (typeof mutation.idempotencyKey === 'string' && mutation.idempotencyKey.trim()
        ? mutation.idempotencyKey.trim()
        : null);

    const actionType = String(mutation.action_type || mutation.action || '').trim().toLowerCase();
    const isAdditive = Boolean(
      mutation.is_additive === true ||
      mutation.additive === true ||
      mutation.mode === 'additive' ||
      ADDITIVE_ACTION_SET.has(actionType)
    );

    const entityKey = mutation.entity_key ||
      mutation.entityKey ||
      (mutation.entity_type && mutation.entity_id ? `${mutation.entity_type}:${mutation.entity_id}` : null) ||
      mutation.entity_id ||
      mutation.entityId ||
      null;

    const clientTsRaw = mutation.client_timestamp ?? mutation.clientTimestamp ?? mutation.queuedAt ?? null;
    const clientMs = toEpochMs(clientTsRaw);

    if (idempotencyKey && seenIdempotencyKeys.has(idempotencyKey)) {
      const decision = {
        id: mutation.id || null,
        idempotency_key: idempotencyKey,
        entity_key: entityKey,
        action_type: actionType || 'generic_mutation',
        status: 'duplicate_skipped',
        client_timestamp: clientTsRaw,
        server_updated_at: null,
        conflict: null,
        mutation,
      };
      decisions.push(decision);
      duplicatesSkipped.push(decision);
      continue;
    }

    if (idempotencyKey) {
      seenIdempotencyKeys.add(idempotencyKey);
    }

    const serverRecord = entityKey && Object.prototype.hasOwnProperty.call(snapshots, entityKey)
      ? snapshots[entityKey]
      : (mutation.entity_id && Object.prototype.hasOwnProperty.call(snapshots, mutation.entity_id)
        ? snapshots[mutation.entity_id]
        : null);

    const serverUpdatedAtRaw = serverRecord && typeof serverRecord === 'object'
      ? (serverRecord.server_updated_at ?? serverRecord.updated_at ?? null)
      : (serverRecord ?? null);
    const serverMs = toEpochMs(serverUpdatedAtRaw);

    const isServerNewer = !isAdditive && serverMs !== null && (clientMs === null || serverMs > clientMs);

    if (isServerNewer) {
      const conflict = {
        entity_key: entityKey,
        action_type: actionType || 'mutable_update',
        client_timestamp: clientTsRaw,
        server_updated_at: serverUpdatedAtRaw,
        delta_ms: clientMs !== null ? serverMs - clientMs : null,
        server_snapshot: serverRecord && typeof serverRecord === 'object' ? serverRecord : { server_updated_at: serverUpdatedAtRaw },
        reason: 'Server State Is Newer Than Queued Offline Mutation',
      };
      const decision = {
        id: mutation.id || null,
        idempotency_key: idempotencyKey,
        entity_key: entityKey,
        action_type: actionType || 'mutable_update',
        status: 'conflict_server_newer',
        client_timestamp: clientTsRaw,
        server_updated_at: serverUpdatedAtRaw,
        conflict,
        mutation,
      };
      decisions.push(decision);
      conflicts.push(decision);
      continue;
    }

    const decision = {
      id: mutation.id || null,
      idempotency_key: idempotencyKey,
      entity_key: entityKey,
      action_type: actionType || 'generic_mutation',
      status: 'apply',
      client_timestamp: clientTsRaw,
      server_updated_at: serverUpdatedAtRaw,
      conflict: null,
      mutation,
    };
    decisions.push(decision);
    toApply.push(mutation);
  }

  return {
    decisions,
    toApply,
    conflicts,
    duplicatesSkipped,
    summary: {
      total: decisions.length,
      applyCount: toApply.length,
      conflictCount: conflicts.length,
      duplicateCount: duplicatesSkipped.length,
    },
  };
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
    staff_context: offlineWriteContext(),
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
 * Clears all queued offline actions from localStorage and fallback stores.
 */
export function clearOfflineQueue() {
  memoryIdbFallback = [];
  memorySecrets.clear();
  holds.clear();
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
      window.localStorage.removeItem(IDB_FALLBACK_KEY);
    } catch {
      // ignore storage errors in private browsing
    }
  }
  // Best-effort clear of IndexedDB object store when present
  const idb = getIndexedDbGlobal();
  if (idb) {
    openOfflineDatabase()
      .then((db) => {
        if (!db) return;
        try {
          const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
          tx.objectStore(IDB_STORE_NAME).clear();
          tx.oncomplete = () => { try { db.close(); } catch { /* ignore */ } };
          tx.onerror = () => { try { db.close(); } catch { /* ignore */ } };
        } catch {
          try { db.close(); } catch { /* ignore */ }
        }
      })
      .catch(() => { /* non-fatal */ });
  }
  dispatchQueueChange({ count: 0 });
}

function isPermanentClientError(status) {
  return status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429;
}

async function refusalReason(res, status) {
  let json = null;
  try { json = typeof res?.clone === 'function' ? await res.clone().json() : await res?.json?.(); } catch { json = null; }
  const err = json?.error;
  const text = typeof err === 'string' ? err : (err?.message || json?.message || '');
  return text || `The Server Refused This Change (${status})`;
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
    const idbSnapshot = await listIdbMutations();
    const legacySnapshot = getPendingOfflineActions();
    if (idbSnapshot.length === 0 && legacySnapshot.length === 0) {
      return { flushed: 0, failed: 0, held: 0, signInRequired: false, remaining: 0 };
    }

    const fetcher = typeof fetchImpl === 'function' ? fetchImpl : commanderFetch;
    const processedIdbIds = new Set();
    let flushed = 0;
    let failed = 0;
    let held = 0;
    let signInRequired = false;

    // 1. Drain IndexedDB / IDB-fallback mutations, oldest first. Replays need
    //    the staff session that queued them; without one nothing is sent.
    for (const item of idbSnapshot) {
      processedIdbIds.add(item.id);
      if (!canReplayHere(item)) continue;
      if (signInRequired) {
        holds.set(item.id, { hold: 'needs_sign_in', reason: 'Sign In Again, Then Changes Will Sync' });
        held += 1;
        continue;
      }
      const resolvedUrl = resolveOfflineActionUrl(item.action_type, item.url);
      if (!resolvedUrl) {
        recordOutcome(item, 'Invalid Destination');
        failed += 1;
        await removeIdbMutation(item.id);
        continue;
      }

      const init = {
        method: item.method || 'POST',
        headers: item.headers && typeof item.headers === 'object' ? { ...item.headers } : {},
      };
      if (item.idempotency_key && !init.headers['X-Idempotency-Key'] && !init.headers['x-idempotency-key']) {
        init.headers['X-Idempotency-Key'] = item.idempotency_key;
      }
      if (item.body !== null && item.body !== undefined) {
        init.body = typeof item.body === 'string' ? item.body : JSON.stringify(item.body);
      }

      if (item.desk) {
        let prepared = null;
        try {
          const { prepareDeskReplay } = await import('./offlineDesk');
          prepared = await prepareDeskReplay(item, fetcher);
        } catch {
          prepared = null;
        }
        if (!prepared) { failed += 1; continue; }
        if (prepared.hold) {
          holds.set(item.id, { hold: prepared.hold, reason: prepared.reason });
          held += 1;
          continue;
        }
        Object.assign(init, prepared.init);
        if (item.idempotency_key && !Object.keys(init.headers).some((k) => /idempotency-key$/i.test(k))) {
          init.headers['X-Idempotency-Key'] = item.idempotency_key;
        }
      }

      try {
        const isTabletWrite = item.body?.source === 'table_tablet' &&
          (resolvedUrl === '/api/commander/services/request' || resolvedUrl === '/api/commander/floor-call');
        let send = fetcher;
        if (isTabletWrite) {
          const { deviceCredentialFetch } = await import('./deviceCredentialClient');
          send = deviceCredentialFetch(item.body.venue_id, item.body.table_number);
        }
        const res = await send(resolvedUrl, init);
        const status = Number(res?.status);
        const isSuccess = Boolean(res?.ok) || (status >= 200 && status < 300);

        if (isSuccess) {
          holds.delete(item.id);
          recordOutcome(item, 'Synced');
          flushed += 1;
          await removeIdbMutation(item.id);
        } else if (status === 401) {
          // The session expired: keep everything and ask staff to sign in.
          signInRequired = true;
          holds.set(item.id, { hold: 'needs_sign_in', reason: 'Sign In Again, Then Changes Will Sync' });
          held += 1;
        } else if (isPermanentClientError(status)) {
          recordOutcome(item, 'Rejected (' + status + ')', await refusalReason(res, status));
          failed += 1;
          holds.delete(item.id);
          await removeIdbMutation(item.id);
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }
    }

    // 2. Drain legacy localStorage queue
    const processedLegacyIds = new Set(legacySnapshot.map((item) => item.id));
    const keptLegacy = [];

    for (const item of legacySnapshot) {
      if (processedIdbIds.has(item.id)) continue;
      if (!canReplayHere(item)) {
        keptLegacy.push(item);
        continue;
      }
      const resolvedUrl = resolveOfflineActionUrl(item.action_type, item.url);
      if (!resolvedUrl) {
        recordOutcome(item, 'Invalid Destination');
        failed += 1;
        continue;
      }

      const init = {
        method: item.method || 'POST',
        headers: item.headers && typeof item.headers === 'object' ? { ...item.headers } : {},
      };

      if (item.body !== null && item.body !== undefined) {
        init.body = typeof item.body === 'string' ? item.body : JSON.stringify(item.body);
      }

      try {
        const res = await fetcher(resolvedUrl, init);
        const status = Number(res?.status);
        const isSuccess = Boolean(res?.ok) || (status >= 200 && status < 300);

        if (isSuccess) {
          recordOutcome(item, 'Synced');
          flushed += 1;
        } else if (isPermanentClientError(status)) {
          recordOutcome(item, 'Rejected (' + status + ')', await refusalReason(res, status));
          failed += 1;
        } else {
          failed += 1;
          keptLegacy.push(item);
        }
      } catch {
        failed += 1;
        keptLegacy.push(item);
      }
    }

    // Preserve any new legacy actions enqueued while the flush was running
    const latestLegacy = getPendingOfflineActions();
    const newlyAddedLegacy = latestLegacy.filter((item) => !processedLegacyIds.has(item.id));
    const finalLegacyQueue = [...keptLegacy, ...newlyAddedLegacy].slice(-MAX_QUEUE_ITEMS);
    if (legacySnapshot.length > 0 || finalLegacyQueue.length !== latestLegacy.length) {
      writeRawQueue(finalLegacyQueue);
    }

    const latestIdb = await listIdbMutations();
    const totalRemaining = latestIdb.length + finalLegacyQueue.length;
    const result = { flushed, failed, held, signInRequired, remaining: totalRemaining };
    dispatchQueueChange({ count: totalRemaining, ...result });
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
  IDB_DB_NAME,
  IDB_STORE_NAME,
  IDB_DB_VERSION,
  IDB_FALLBACK_KEY,
  ADDITIVE_OFFLINE_ACTIONS,
  OFFLINE_ACTION_ROUTE_MAP,
  resolveOfflineActionUrl,
  enqueueOfflineAction,
  getPendingOfflineActions,
  flushOfflineQueue,
  clearOfflineQueue,
  reconcileOfflineMutations,
  enqueueIdbMutation,
  listIdbMutations,
  removeIdbMutation,
  getOfflineQueueStats,
  dismissOfflineReceipt,
  discardOfflineItem,
};

export default offlineQueue;
