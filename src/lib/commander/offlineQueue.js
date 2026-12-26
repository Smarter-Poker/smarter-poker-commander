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
  'member_checkin',
  'freeroll_checkin',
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
  member_checkin: '/api/commander/members/checkin',
  freeroll_checkin: '/api/commander/freerolls',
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

/** The practice cashier is open in this tab (practiceWall.js). */
const practiceOn = () => typeof window !== 'undefined' && Boolean(window.__cashierPractice);

const ADDITIVE_ACTION_SET = new Set(ADDITIVE_OFFLINE_ACTIONS);

let activeFlushPromise = null;

// ── Credentials are never written to device storage ──
// The staff session, cookies and tokens are dropped: a replay is sent under the
// live session of the same person (canReplayHere). A write approved by a PIN is
// not queued at all, because it could not be sent again without that approval.
const SESSION_HEADERS = new Set(['authorization', 'cookie', 'x-staff-session', 'x-csrf-token', 'x-device-credential']);
const APPROVAL_KEYS = new Set(['x-staff-override', 'x-approver-pin', 'x-approver-qr', 'override_staff_session', 'staff_pin', 'approver_pin', 'approver_qr', 'manager_pin', 'owner_pin', 'pin_code', 'second_staff_pin', 'dual_custody_pin']);
const SCRUBBED_BODY_KEYS = new Set([
  'pin',
  'pin_code',
  'manager_pin',
  'supervisor_pin',
  'second_approver_pin',
  'id_number',
  'ssn',
  'ein',
  'owner_pin',
  'staff_pin',
  'approver_pin',
  'second_staff_pin',
  'dual_custody_pin',
  'override_staff_session',
  'x-staff-override',
  'x-staff-session',
  'x-device-credential',
  'authorization',
  'cookie',
]);

function carriesApproval(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && Object.entries(value).some(([k, v]) => APPROVAL_KEYS.has(k.toLowerCase()) && v !== undefined && v !== null && v !== '');
}

const withoutSession = (headers) => Object.fromEntries(
  Object.entries(headers || {}).filter(([k]) => !SESSION_HEADERS.has(String(k).trim().toLowerCase())),
);

export function scrubOfflinePayloadSecrets(payload, depth = 0) {
  if (payload === undefined || payload === null) return null;
  if (depth > 8) return null;
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        const parsed = JSON.parse(payload);
        return JSON.stringify(scrubOfflinePayloadSecrets(parsed, depth + 1));
      } catch {
        return payload;
      }
    }
    return payload;
  }
  if (Array.isArray(payload)) {
    return payload.map((item) => scrubOfflinePayloadSecrets(item, depth + 1));
  }
  if (typeof payload === 'object') {
    const cleaned = {};
    for (const [k, v] of Object.entries(payload)) {
      if (SCRUBBED_BODY_KEYS.has(String(k).trim().toLowerCase())) continue;
      cleaned[k] = v === undefined ? undefined : scrubOfflinePayloadSecrets(v, depth + 1);
    }
    return cleaned;
  }
  return payload;
}

// Queued items that wait for staff (a new sign-in). Memory only: the next
// replay works them out again.
const holds = new Map();
const SIGN_IN_HOLD = Object.freeze({ hold: 'needs_sign_in', reason: 'Sign In Again, Then Changes Will Sync' });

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
    if (item.label) receipt.label = String(item.label).slice(0, 80);
  }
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
    if (item.label) row.label = String(item.label).slice(0, 80);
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

function openOfflineDatabase({ readOnly = false } = {}) {
  const idb = getIndexedDbGlobal();
  if (!idb) return Promise.resolve(null);

  return new Promise((resolve) => {
    try {
      const request = readOnly ? idb.open(IDB_DB_NAME) : idb.open(IDB_DB_NAME, IDB_DB_VERSION);
      request.onupgradeneeded = (event) => {
        if (readOnly) {
          // Diagnostics must not create/upgrade a queue database just to inspect it.
          try { request.transaction?.abort(); } catch { /* unavailable storage */ }
          resolve(null);
          return;
        }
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

  const headers = input.headers && typeof input.headers === 'object' ? input.headers : {};
  const rawBody = input.body === undefined ? null : input.body;
  if (carriesApproval(headers) || carriesApproval(rawBody)) return null;
  const body = scrubOfflinePayloadSecrets(rawBody);

  return {
    id,
    staff_context: input.staff_context ?? offlineWriteContext(),
    idempotency_key: idempotencyKey,
    url: resolvedUrl,
    method: String(input.method || 'POST').toUpperCase(),
    body,
    headers: withoutSession(headers),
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
  // A practice write is never real work to send later.
  if (practiceOn()) return null;
  const normalized = normalizeIdbMutation(mutation);
  if (!normalized) return null;
  // A full queue refuses the new entry (the screen says it was not saved)
  // instead of pushing the oldest one out unseen.
  const waiting = await listIdbMutations();
  if (waiting.length >= MAX_QUEUE_ITEMS && !waiting.some((item) => item.id === normalized.id)) return null;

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

/** Every stored mutation, expired ones too, oldest first. */
async function readStoredMutations({ readOnly = false } = {}) {
  const db = await openOfflineDatabase({ readOnly });
  if (db) {
    let all = null;
    try {
      all = await new Promise((resolve) => {
        const req = db.transaction(IDB_STORE_NAME, 'readonly').objectStore(IDB_STORE_NAME).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve(null);
      });
    } catch { /* fall back below */ }
    try { db.close(); } catch { /* ignore */ }
    if (all) {
      // An entry IndexedDB would not take is in the fallback store: it counts too.
      const ids = new Set(all.map((item) => item?.id));
      return [...all, ...readFallbackIdbStore().filter((item) => !ids.has(item?.id))];
    }
  }
  return readFallbackIdbStore();
}

/**
 * An entry that waited longer than the queue keeps it is never sent late and
 * never forgotten: it leaves the queue and is listed as Needs Attention for the
 * person who made it.
 */
async function expireOldMutations() {
  const now = Date.now();
  const stored = await readStoredMutations();
  const fallback = readFallbackIdbStore();
  const readable = fallback.filter((item) => typeof item?.id === 'string' && item.id.trim());
  if (readable.length !== fallback.length) writeFallbackIdbStore(readable);
  for (const item of stored) {
    if (typeof item?.id !== 'string' || !item.id.trim() || filterValidIdbMutations([item], now).length) continue;
    recordOutcome(item, 'Expired', 'Not Sent: It Waited More Than 24 Hours. Enter It Again If It Is Still Needed.');
    await removeIdbMutation(item.id);
  }
}

/**
 * Lists all non-expired mutations stored in the IndexedDB queue (or fallback store),
 * ordered chronologically by `queuedAt`. `readOnly` preserves expired fallback
 * records and avoids database creation. Safe when `window` / `indexedDB` is undefined.
 * @returns {Promise<Array<object>>}
 */
export async function listIdbMutations({ readOnly = false } = {}) {
  if (!readOnly) await expireOldMutations();
  return filterValidIdbMutations(await readStoredMutations({ readOnly }))
    .sort((a, b) => (Number(a.queuedAt) || 0) - (Number(b.queuedAt) || 0))
    .slice(0, MAX_QUEUE_ITEMS);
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
  holds.delete(targetId);
  if (removed) {
    dispatchQueueChange({ removedId: targetId });
  }
  return { removed, id: targetId };
}

/**
 * Returns live diagnostics for the offline queue across IndexedDB and localStorage.
 * With `readOnly`, inspection never prunes fallback records or initializes the database.
 * Safe in SSR / Node environments where `window` and `indexedDB` are undefined.
 * @returns {Promise<object>}
 */
export async function getOfflineQueueStats({ readOnly = false } = {}) {
  const idbGlobal = getIndexedDbGlobal();
  const idbAvailable = Boolean(idbGlobal);
  const localStorageAvailable = hasLocalStorageSafe();
  const localItems = readOnly ? filterValidItems(readRawQueue()).slice(-MAX_QUEUE_ITEMS) : getPendingOfflineActions();
  const idbItems = await listIdbMutations({ readOnly });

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
  if (practiceOn()) return null;
  if (typeof url !== 'string' || !url.trim()) return null;

  const safeHeaders = headers && typeof headers === 'object' ? withoutSession(headers) : {};
  const safeBody = body === undefined || body === null ? null : scrubOfflinePayloadSecrets(body);

  const item = {
    id: generateActionId(),
    staff_context: offlineWriteContext(),
    url: url.trim(),
    method: String(method || 'POST').toUpperCase(),
    body: safeBody,
    headers: safeHeaders,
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

async function readRefusal(res, status) {
  let json = null;
  try { json = typeof res?.clone === 'function' ? await res.clone().json() : await res?.json?.(); } catch { json = null; }
  const err = json?.error;
  const text = typeof err === 'string' ? err : (err?.message || json?.message || '');
  return {
    code: json?.code || err?.code || null,
    text: text || `The Server Refused This Change (${status})`,
  };
}

/**
 * One replay at a time on this device: every open tab hears the connection
 * return, and two of them must not send the same entry together. The second
 * waits, then finds the queue already empty.
 */
function oneReplayAtATime(run) {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : null;
  return typeof locks?.request === 'function' ? locks.request('commander-offline-replay', run) : run();
}

/**
 * Sequentially replays all pending queued actions using fetchImpl (defaults to commanderFetch).
 * - Removes items that succeed (2xx) or fail with permanent 4xx (except 408 / 429).
 * - Keeps items that fail with 5xx, 408, 429, or network errors for the next retry.
 * - Does nothing while the practice cashier is open: a real queued sale sent
 *   into the practice room would be answered "recorded" and dropped. A flush
 *   already running stops before its next item, and an item the practice wall
 *   refuses half way stays queued.
 * @param {typeof commanderFetch} [fetchImpl]
 * @returns {Promise<{ flushed: number, failed: number, remaining: number }>}
 */
export async function flushOfflineQueue(fetchImpl = commanderFetch) {
  if (practiceOn()) return { flushed: 0, failed: 0, remaining: 0 };
  if (activeFlushPromise) return activeFlushPromise;

  const runner = oneReplayAtATime(async () => {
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
        holds.set(item.id, SIGN_IN_HOLD);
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

      try {
        const isTabletWrite = item.body?.source === 'table_tablet' &&
          (resolvedUrl === '/api/commander/services/request' || resolvedUrl === '/api/commander/floor-call');
        let send = fetcher;
        if (isTabletWrite) {
          const { deviceCredentialFetch } = await import('./deviceCredentialClient');
          send = deviceCredentialFetch(item.body.venue_id, item.body.table_number);
        }
        if (practiceOn()) break;
        // Asked again just before sending: staff may have changed meanwhile.
        if (!canReplayHere(item)) continue;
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
          holds.set(item.id, SIGN_IN_HOLD);
          held += 1;
        } else if (isPermanentClientError(status) && !practiceOn()) {
          const refusal = await readRefusal(res, status);
          failed += 1;
          // The first send is still being recorded: ask again later.
          if (refusal.code === 'REQUEST_IN_PROGRESS') continue;
          recordOutcome(item, 'Rejected (' + status + ')', refusal.text);
          holds.delete(item.id);
          await removeIdbMutation(item.id);
        } else {
          failed += 1;
        }
      } catch (err) {
        failed += 1;
        // No connection again: what is left waits, still in order.
        if (err?.name === 'TypeError') break;
      }
    }

    // 2. Drain legacy localStorage queue
    const processedLegacyIds = new Set(legacySnapshot.map((item) => item.id));
    const keptLegacy = [];

    for (const item of legacySnapshot) {
      if (processedIdbIds.has(item.id)) continue;
      if (!canReplayHere(item) || practiceOn()) {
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
        } else if (isPermanentClientError(status) && !practiceOn()) {
          recordOutcome(item, 'Rejected (' + status + ')', (await readRefusal(res, status)).text);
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
  });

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
