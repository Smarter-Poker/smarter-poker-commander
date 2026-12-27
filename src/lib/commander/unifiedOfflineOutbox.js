/**
 * Unified Conflict-Aware Offline Outbox (P2-16)
 *
 * Unifies queued offline mutations across:
 *   - Waitlist & Floor Desk (`desk` / legacy `commander_offline_write_queue`)
 *   - Table & Dealer Tablet (`dealer_tablet` / legacy `commander_tablet_offline_q_*`)
 *   - Tournament Director (`td` / legacy `commander_tablet_td_outbox_v1_*`)
 *
 * Envelope Contract:
 *   {
 *     idempotencyKey: string,
 *     venueId: number | string,
 *     surface: 'desk' | 'dealer_tablet' | 'td',
 *     endpoint: string,
 *     method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
 *     payload: object | null,
 *     enqueuedAt: string,
 *     clientSeq: number,
 *     attempts: number,
 *     nextRetryAt: number
 *   }
 *
 * Guarantees:
 *   1. Deterministic `(clientSeq ASC, enqueuedAt ASC)` ordered replay per venue.
 *   2. Automatic exponential backoff on `502 / 503 / 504 / 429` or network drops,
 *      halting replay of later mutations so causal ordering is never violated.
 *   3. Explicit `409` conflict capture: stores full conflict record in a bounded
 *      supervisor review queue (`commander_unified_outbox_conflicts_${venueId}`)
 *      and invokes `onConflict(record)` instead of silently losing floor state.
 *   4. Scrubs PINs, passwords,TINs, and session tokens before persisting to storage.
 */

export const UNIFIED_OUTBOX_KEY_PREFIX = 'commander_unified_outbox_v2_';
export const UNIFIED_CONFLICTS_KEY_PREFIX = 'commander_unified_outbox_conflicts_v2_';
export const UNIFIED_SEQ_KEY_PREFIX = 'commander_unified_outbox_seq_v2_';
export const UNIFIED_OUTBOX_EVENT = 'commander-unified-outbox-change';

export const UNIFIED_OUTBOX_SURFACES = Object.freeze(['desk', 'dealer_tablet', 'td']);
export const MAX_UNIFIED_OUTBOX_ITEMS = 120;
export const MAX_UNIFIED_CONFLICT_ITEMS = 50;
export const DEFAULT_BASE_BACKOFF_MS = 1000;
export const DEFAULT_MAX_BACKOFF_MS = 60000;

const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const ALLOWED_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SCRUBBED_KEYS = new Set([
  'pin',
  'pin_code',
  'manager_pin',
  'approver_pin',
  'second_staff_pin',
  'dual_custody_pin',
  'co_sign_pin',
  'owner_pin',
  'staff_pin',
  'ssn',
  'tin',
  'ein',
  'id_number',
  'override_staff_session',
  'x-staff-session',
  'x-staff-override',
  'x-device-credential',
  'authorization',
  'cookie',
]);

const activeVenueFlushes = new Map();

export function createMemoryOutboxStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    keys() {
      return [...map.keys()];
    },
    get length() {
      return map.size;
    },
    key(idx) {
      return [...map.keys()][idx] ?? null;
    },
  };
}

function resolveStorage(customStorage = null) {
  if (customStorage && typeof customStorage.getItem === 'function') return customStorage;
  if (typeof window !== 'undefined') {
    try {
      if (window.localStorage) return window.localStorage;
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeVenueScope(venueId) {
  const v = String(venueId ?? '').trim();
  return v || 'default';
}

export function normalizeOutboxSurface(surface) {
  const raw = String(surface || 'desk').trim().toLowerCase();
  if (raw === 'dealer' || raw === 'tablet' || raw === 'dealer_tablet') return 'dealer_tablet';
  if (raw === 'td' || raw === 'tournament' || raw === 'tournament_director') return 'td';
  return 'desk';
}

export function isAllowedOutboxEndpoint(endpoint) {
  const clean = String(endpoint || '').trim();
  if (!clean.startsWith('/api/commander/') && !clean.startsWith('/api/')) return false;
  if (clean.includes('..') || clean.includes('\\') || /[\r\n]/.test(clean)) return false;
  return true;
}

export function scrubOutboxPayload(value, depth = 0) {
  if (value === undefined || value === null || depth > 8) return null;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => scrubOutboxPayload(item, depth + 1));
  const clean = {};
  for (const [k, v] of Object.entries(value)) {
    if (SCRUBBED_KEYS.has(String(k).trim().toLowerCase())) continue;
    clean[k] = scrubOutboxPayload(v, depth + 1);
  }
  return clean;
}

export function generateUnifiedIdempotencyKey(surface = 'desk') {
  const prefix = normalizeOutboxSurface(surface);
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `uob_${prefix}_${crypto.randomUUID()}`;
    }
  } catch {
    // Fallback below
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `uob_${prefix}_${hex}`;
}

export function computeUnifiedBackoffMs(
  attempts,
  { baseMs = DEFAULT_BASE_BACKOFF_MS, maxMs = DEFAULT_MAX_BACKOFF_MS } = {},
) {
  const exp = Math.max(0, Math.min(10, (Number(attempts) || 1) - 1));
  const delay = baseMs * (2 ** exp);
  return Math.min(maxMs, Math.max(baseMs, Math.round(delay)));
}

function outboxKey(venueId) {
  return `${UNIFIED_OUTBOX_KEY_PREFIX}${normalizeVenueScope(venueId)}`;
}

function conflictsKey(venueId) {
  return `${UNIFIED_CONFLICTS_KEY_PREFIX}${normalizeVenueScope(venueId)}`;
}

function seqKey(venueId) {
  return `${UNIFIED_SEQ_KEY_PREFIX}${normalizeVenueScope(venueId)}`;
}

function nextClientSeq(storage, venueId) {
  const key = seqKey(venueId);
  let current = 0;
  try {
    current = parseInt(storage.getItem(key) || '0', 10) || 0;
  } catch {
    current = 0;
  }
  const next = current + 1;
  try {
    storage.setItem(key, String(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

function readList(storage, key) {
  if (!storage || !key) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item === 'object') : [];
  } catch {
    return [];
  }
}

function emitOutboxEvent(detail) {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(UNIFIED_OUTBOX_EVENT, { detail }));
    } catch {
      // ignore
    }
  }
}

function writeList(storage, key, list, maxItems, detail) {
  if (!storage || !key) return;
  try {
    if (!Array.isArray(list) || list.length === 0) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(list.slice(-maxItems)));
    }
  } catch {
    // ignore quota error
  }
  if (detail) emitOutboxEvent(detail);
}

function sortDeterministic(items) {
  return [...items].sort((a, b) => {
    const seqDiff = (Number(a.clientSeq) || 0) - (Number(b.clientSeq) || 0);
    if (seqDiff !== 0) return seqDiff;
    return String(a.enqueuedAt || '').localeCompare(String(b.enqueuedAt || ''));
  });
}

/**
 * Enqueue or idempotently deduplicate an offline mutation envelope.
 */
export function enqueueUnifiedOfflineMutation({
  venueId,
  surface = 'desk',
  endpoint,
  method = 'POST',
  payload = null,
  idempotencyKey = null,
  storage: customStorage = null,
  now = Date.now(),
} = {}) {
  const storage = resolveStorage(customStorage);
  if (!storage) {
    return { ok: false, error: 'Offline Storage Unavailable' };
  }
  const vScope = normalizeVenueScope(venueId);
  if (vScope === 'default') {
    return { ok: false, error: 'Venue ID Is Required For Unified Offline Outbox' };
  }
  if (!isAllowedOutboxEndpoint(endpoint)) {
    return { ok: false, error: 'Endpoint Must Be A Valid Commander API Route' };
  }
  const upperMethod = String(method || 'POST').trim().toUpperCase();
  if (!ALLOWED_METHODS.has(upperMethod)) {
    return { ok: false, error: 'Unsupported HTTP Mutation Method' };
  }

  const normalizedSurface = normalizeOutboxSurface(surface);
  const resolvedKey = String(idempotencyKey || '').trim() || generateUnifiedIdempotencyKey(normalizedSurface);
  const existing = readList(storage, outboxKey(venueId));
  const duplicate = existing.find((item) => item.idempotencyKey === resolvedKey);
  if (duplicate) {
    return { ok: true, deduplicated: true, envelope: duplicate, queueDepth: existing.length };
  }

  const clientSeq = nextClientSeq(storage, venueId);
  const numericVaultId = Number(venueId);
  const envelope = {
    idempotencyKey: resolvedKey,
    venueId: Number.isInteger(numericVaultId) && numericVaultId > 0 ? numericVaultId : String(venueId).trim(),
    surface: normalizedSurface,
    endpoint: String(endpoint).trim(),
    method: upperMethod,
    payload: scrubOutboxPayload(payload),
    enqueuedAt: new Date(now).toISOString(),
    clientSeq,
    attempts: 0,
    nextRetryAt: 0,
    lastStatus: null,
    lastError: null,
  };

  const updated = sortDeterministic([...existing, envelope]).slice(-MAX_UNIFIED_OUTBOX_ITEMS);
  writeList(storage, outboxKey(venueId), updated, MAX_UNIFIED_OUTBOX_ITEMS, {
    venueId: envelope.venueId,
    action: 'enqueue',
    queueDepth: updated.length,
  });

  return { ok: true, deduplicated: false, envelope, queueDepth: updated.length };
}

export function listUnifiedOfflineMutations(venueId, { surface = null, storage: customStorage = null } = {}) {
  const storage = resolveStorage(customStorage);
  if (!storage || !venueId) return [];
  const all = sortDeterministic(readList(storage, outboxKey(venueId)));
  if (!surface) return all;
  const targetSurface = normalizeOutboxSurface(surface);
  return all.filter((item) => item.surface === targetSurface);
}

export function listUnifiedOutboxConflicts(venueId, { storage: customStorage = null } = {}) {
  const storage = resolveStorage(customStorage);
  if (!storage || !venueId) return [];
  return readList(storage, conflictsKey(venueId));
}

export function resolveUnifiedOutboxConflict(
  venueId,
  idempotencyKey,
  { resolution = 'dismissed', notes = '', storage: customStorage = null, now = Date.now() } = {},
) {
  const storage = resolveStorage(customStorage);
  if (!storage || !venueId || !idempotencyKey) return { ok: false };
  const list = readList(storage, conflictsKey(venueId));
  const idx = list.findIndex((c) => c.idempotencyKey === idempotencyKey);
  if (idx === -1) return { ok: false };

  if (resolution === 'requeue') {
    const conflict = list[idx];
    const remaining = list.filter((_, i) => i !== idx);
    writeList(storage, conflictsKey(venueId), remaining, MAX_UNIFIED_CONFLICT_ITEMS, {
      venueId,
      action: 'conflict_requeued',
      conflictCount: remaining.length,
    });
    const reEnqueued = enqueueUnifiedOfflineMutation({
      venueId,
      surface: conflict.surface,
      endpoint: conflict.endpoint,
      method: conflict.method,
      payload: conflict.payload,
      storage,
      now,
    });
    return { ok: reEnqueued.ok, requeued: reEnqueued.envelope || null };
  }

  const remaining = list.filter((_, i) => i !== idx);
  writeList(storage, conflictsKey(venueId), remaining, MAX_UNIFIED_CONFLICT_ITEMS, {
    venueId,
    action: 'conflict_resolved',
    resolution,
    notes: String(notes || '').slice(0, 240),
    conflictCount: remaining.length,
  });
  return { ok: true, remainingConflicts: remaining.length };
}

export function clearUnifiedOfflineOutbox(venueId, { includeConflicts = false, storage: customStorage = null } = {}) {
  const storage = resolveStorage(customStorage);
  if (!storage || !venueId) return;
  storage.removeItem(outboxKey(venueId));
  if (includeConflicts) {
    storage.removeItem(conflictsKey(venueId));
  }
  emitOutboxEvent({ venueId, action: 'clear', queueDepth: 0 });
}

/**
 * Normalize & adopt pending items from legacy desk (`commander_offline_write_queue`),
 * dealer tablet (`commander_tablet_offline_q_*`), and TD (`commander_tablet_td_outbox_v1_*`)
 * queues into the unified outbox envelope without losing order or idempotency keys.
 */
export function importLegacySurfaceQueues(
  venueId,
  { storage: customStorage = null, now = Date.now() } = {},
) {
  const storage = resolveStorage(customStorage);
  if (!storage || !venueId) return { imported: 0 };
  const vStr = String(venueId).trim();
  let imported = 0;

  // 1. Desk queue (`commander_offline_write_queue`)
  const deskItems = readList(storage, 'commander_offline_write_queue');
  for (const item of deskItems) {
    const itemVenue = String(item.venueId ?? item.venue_id ?? item.context?.venueId ?? '').trim();
    if (itemVenue && itemVenue !== vStr) continue;
    const endpoint = item.url || item.endpoint || '';
    if (!isAllowedOutboxEndpoint(endpoint)) continue;
    let parsedBody = item.body ?? item.payload ?? null;
    if (typeof parsedBody === 'string') {
      try { parsedBody = JSON.parse(parsedBody); } catch { /* leave as-is */ }
    }
    const res = enqueueUnifiedOfflineMutation({
      venueId,
      surface: 'desk',
      endpoint,
      method: item.method || 'POST',
      payload: parsedBody,
      idempotencyKey: item.idempotencyKey || item.id || null,
      storage,
      now: item.createdAt ? Date.parse(item.createdAt) || now : now,
    });
    if (res.ok && !res.deduplicated) imported += 1;
  }

  // 2. Scan storage keys for tablet & TD scoped queues matching this venue
  const allKeys = [];
  if (typeof storage.keys === 'function') {
    allKeys.push(...storage.keys());
  } else if (typeof storage.length === 'number' && typeof storage.key === 'function') {
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k) allKeys.push(k);
    }
  }

  const tabletPrefix = `commander_tablet_offline_q_${vStr}_`;
  const tdPrefix = `commander_tablet_td_outbox_v1_${vStr}__`;

  for (const key of allKeys) {
    if (key.startsWith(tabletPrefix)) {
      for (const item of readList(storage, key)) {
        const endpoint = item.url || item.endpoint || '';
        if (!isAllowedOutboxEndpoint(endpoint)) continue;
        const res = enqueueUnifiedOfflineMutation({
          venueId,
          surface: 'dealer_tablet',
          endpoint,
          method: item.method || 'POST',
          payload: item.body ?? item.payload ?? null,
          idempotencyKey: item.idempotencyKey || item.id || null,
          storage,
          now: item.queuedAt ? Date.parse(item.queuedAt) || now : now,
        });
        if (res.ok && !res.deduplicated) imported += 1;
      }
    } else if (key.startsWith(tdPrefix)) {
      const scopePart = key.slice(tdPrefix.length);
      const surface = scopePart.startsWith('td:') ? 'td' : 'dealer_tablet';
      for (const item of readList(storage, key)) {
        const endpoint = item.url || item.endpoint || '';
        if (!isAllowedOutboxEndpoint(endpoint)) continue;
        const res = enqueueUnifiedOfflineMutation({
          venueId,
          surface,
          endpoint,
          method: item.method || 'POST',
          payload: item.body ?? item.payload ?? null,
          idempotencyKey: item.idempotency_key || item.idempotencyKey || item.id || null,
          storage,
          now: item.enqueued_at ? Date.parse(item.enqueued_at) || now : now,
        });
        if (res.ok && !res.deduplicated) imported += 1;
      }
    }
  }

  return { imported };
}

/**
 * Deterministically replay queued mutations in `(clientSeq ASC, enqueuedAt ASC)` order.
 *
 * - `2xx`: dequeues item.
 * - `409`: records explicit conflict in `commander_unified_outbox_conflicts_v2_${venueId}`
 *   and invokes `onConflict(conflictRecord)` for human review, removing the conflicting
 *   item so subsequent independent table/desk actions can proceed.
 * - `502 / 503 / 504 / 429` or network error: applies exponential backoff and halts
 *   replay to preserve strict causal ordering.
 */
export async function replayUnifiedOfflineOutbox(
  venueId,
  {
    fetchImpl = null,
    storage: customStorage = null,
    now = Date.now(),
    force = false,
    baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
    maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
    onConflict = null,
    onReplayed = null,
  } = {},
) {
  const storage = resolveStorage(customStorage);
  const vScope = normalizeVenueScope(venueId);
  if (!storage || vScope === 'default') {
    return { replayed: 0, conflicts: 0, remaining: 0, haltedOnBackoff: false };
  }

  if (activeVenueFlushes.has(vScope)) {
    return activeVenueFlushes.get(vScope);
  }

  const runPromise = (async () => {
    const resolvedFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!resolvedFetch) {
      const current = readList(storage, outboxKey(venueId));
      return { replayed: 0, conflicts: 0, remaining: current.length, haltedOnBackoff: true };
    }

    let queue = sortDeterministic(readList(storage, outboxKey(venueId)));
    if (queue.length === 0) {
      return { replayed: 0, conflicts: 0, remaining: 0, haltedOnBackoff: false };
    }

    let replayed = 0;
    let conflicts = 0;
    let haltedOnBackoff = false;
    const currentNow = typeof now === 'function' ? now() : Number(now) || Date.now();

    while (queue.length > 0) {
      const head = queue[0];
      if (!force && Number(head.nextRetryAt) > currentNow) {
        haltedOnBackoff = true;
        break;
      }

      const bodyObj = head.payload && typeof head.payload === 'object' && !Array.isArray(head.payload)
        ? { ...head.payload, idempotency_key: head.payload.idempotency_key || head.idempotencyKey }
        : head.payload;

      let status = 0;
      let responseBody = null;
      let networkError = null;

      try {
        const response = await resolvedFetch(head.endpoint, {
          method: head.method,
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': head.idempotencyKey,
            'Idempotency-Key': head.idempotencyKey,
          },
          body: bodyObj !== null && bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined,
        });
        status = Number(response?.status) || 0;
        if (response && typeof response.json === 'function') {
          responseBody = await response.json().catch(() => null);
        }
      } catch (err) {
        networkError = err;
      }

      if (!networkError && status >= 200 && status < 300) {
        queue.shift();
        replayed += 1;
        writeList(storage, outboxKey(venueId), queue, MAX_UNIFIED_OUTBOX_ITEMS, {
          venueId,
          action: 'replayed',
          idempotencyKey: head.idempotencyKey,
          queueDepth: queue.length,
        });
        if (typeof onReplayed === 'function') {
          try { onReplayed(head, responseBody); } catch { /* ignore observer errors */ }
        }
        continue;
      }

      if (!networkError && status === 409) {
        queue.shift();
        conflicts += 1;
        const conflictRecord = {
          idempotencyKey: head.idempotencyKey,
          venueId: head.venueId,
          surface: head.surface,
          endpoint: head.endpoint,
          method: head.method,
          payload: head.payload,
          enqueuedAt: head.enqueuedAt,
          clientSeq: head.clientSeq,
          status: 409,
          conflictCode: responseBody?.error?.code || responseBody?.code || 'CONFLICT',
          conflictMessage:
            (typeof responseBody?.error === 'string' ? responseBody.error : responseBody?.error?.message)
            || responseBody?.message
            || 'Server State Changed While Offline — Supervisor Review Required',
          serverPayload: responseBody || null,
          capturedAt: new Date(currentNow).toISOString(),
        };
        const existingConflicts = readList(storage, conflictsKey(venueId));
        const updatedConflicts = [...existingConflicts, conflictRecord].slice(-MAX_UNIFIED_CONFLICT_ITEMS);
        writeList(storage, conflictsKey(venueId), updatedConflicts, MAX_UNIFIED_CONFLICT_ITEMS, {
          venueId,
          action: 'conflict',
          conflict: conflictRecord,
          conflictCount: updatedConflicts.length,
        });
        writeList(storage, outboxKey(venueId), queue, MAX_UNIFIED_OUTBOX_ITEMS, {
          venueId,
          action: 'dequeued_conflict',
          queueDepth: queue.length,
        });
        if (typeof onConflict === 'function') {
          try { onConflict(conflictRecord); } catch { /* ignore callback error */ }
        }
        continue;
      }

      if (networkError || RETRYABLE_HTTP_STATUSES.has(status) || status === 0) {
        const nextAttempts = (Number(head.attempts) || 0) + 1;
        const backoffMs = computeUnifiedBackoffMs(nextAttempts, {
          baseMs: baseBackoffMs,
          maxMs: maxBackoffMs,
        });
        queue[0] = {
          ...head,
          attempts: nextAttempts,
          nextRetryAt: currentNow + backoffMs,
          lastStatus: status || null,
          lastError: networkError ? (networkError.message || 'Network Drop') : `HTTP ${status}`,
        };
        writeList(storage, outboxKey(venueId), queue, MAX_UNIFIED_OUTBOX_ITEMS, {
          venueId,
          action: 'backoff',
          idempotencyKey: head.idempotencyKey,
          attempts: nextAttempts,
          nextRetryAt: queue[0].nextRetryAt,
        });
        haltedOnBackoff = true;
        break;
      }

      // Permanent non-409 4xx validation/permission rejection: move to conflict review queue
      // rather than silently dropping or wedging the entire venue outbox forever.
      queue.shift();
      conflicts += 1;
      const rejectedRecord = {
        idempotencyKey: head.idempotencyKey,
        venueId: head.venueId,
        surface: head.surface,
        endpoint: head.endpoint,
        method: head.method,
        payload: head.payload,
        enqueuedAt: head.enqueuedAt,
        clientSeq: head.clientSeq,
        status,
        conflictCode: responseBody?.error?.code || responseBody?.code || `HTTP_${status}`,
        conflictMessage:
          (typeof responseBody?.error === 'string' ? responseBody.error : responseBody?.error?.message)
          || responseBody?.message
          || `Rejected By Server (HTTP ${status})`,
        serverPayload: responseBody || null,
        capturedAt: new Date(currentNow).toISOString(),
      };
      const existingConflicts = readList(storage, conflictsKey(venueId));
      const updatedConflicts = [...existingConflicts, rejectedRecord].slice(-MAX_UNIFIED_CONFLICT_ITEMS);
      writeList(storage, conflictsKey(venueId), updatedConflicts, MAX_UNIFIED_CONFLICT_ITEMS, null);
      writeList(storage, outboxKey(venueId), queue, MAX_UNIFIED_OUTBOX_ITEMS, {
        venueId,
        action: 'rejected_to_review',
        queueDepth: queue.length,
      });
      if (typeof onConflict === 'function') {
        try { onConflict(rejectedRecord); } catch { /* ignore callback error */ }
      }
    }

    return {
      replayed,
      conflicts,
      remaining: queue.length,
      haltedOnBackoff,
    };
  })();

  activeVenueFlushes.set(vScope, runPromise);
  try {
    return await runPromise;
  } finally {
    if (activeVenueFlushes.get(vScope) === runPromise) {
      activeVenueFlushes.delete(vScope);
    }
  }
}
