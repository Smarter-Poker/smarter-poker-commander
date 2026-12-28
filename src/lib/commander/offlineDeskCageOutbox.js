/**
 * ISP-Outage Cage & Brush-Desk Degraded-Mode Outbox & Member Cache (P4-16)
 *
 * Provides:
 *   1. Bounded per-venue member lookup cache (`cacheVenueMembersSnapshot`,
 *      `searchOfflineCachedMembers`, `purgeOfflineDeskCageState`) with strict
 *      PII minimization (no TIN/SSN, ID images, addresses, or session tokens).
 *   2. Synchronous FIPS-180-4 SHA-256 hash-chained offline mutation outbox
 *      (`enqueueDeskCageOfflineAction`, `listDeskCageOfflineActions`,
 *      `verifyDeskCageOutboxChain`, `replayDeskCageOfflineOutbox`) replaying
 *      sequentially with deterministic `Idempotency-Key` headers.
 *
 * Isomorphic (browser + Node): zero `node:crypto` runtime dependency so client
 * bundles stay lean and deterministic.
 */

export const MEMBER_CACHE_PREFIX = 'commander_offline_members_v1:';
export const OUTBOX_QUEUE_PREFIX = 'commander_offline_outbox_v1:';
export const OUTBOX_CHANGED_EVENT = 'commander:offline-outbox-changed';
export const MAX_CACHED_MEMBERS_PER_VENUE = 2500;
export const MAX_OUTBOX_ACTIONS_PER_VENUE = 200;
export const DEFAULT_MEMBER_CACHE_TTL_MS = 12 * 3600 * 1000;
export const OUTBOX_GENESIS_HASH = 'GENESIS';

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x, n) {
  return (x >>> n) | (x << (32 - n));
}

/**
 * Pure synchronous FIPS-180-4 SHA-256 hex digest over UTF-8 text.
 */
export function sha256HexSync(input) {
  const bytes = new TextEncoder().encode(String(input ?? ''));
  const bitLen = bytes.length * 8;
  const totalLen = (((bytes.length + 9 + 63) >> 6) << 6);
  const buf = new Uint8Array(totalLen);
  buf.set(bytes, 0);
  buf[bytes.length] = 0x80;

  const view = new DataView(buf.buffer);
  const hiBits = Math.floor(bitLen / 0x100000000);
  const loBits = bitLen >>> 0;
  view.setUint32(totalLen - 8, hiBits, false);
  view.setUint32(totalLen - 4, loBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ ((~e) & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

const fallbackMemoryMap = new Map();
const fallbackStorage = {
  get length() {
    return fallbackMemoryMap.size;
  },
  key(index) {
    return Array.from(fallbackMemoryMap.keys())[index] ?? null;
  },
  getItem(k) {
    return fallbackMemoryMap.has(k) ? fallbackMemoryMap.get(k) : null;
  },
  setItem(k, v) {
    fallbackMemoryMap.set(String(k), String(v));
  },
  removeItem(k) {
    fallbackMemoryMap.delete(String(k));
  },
};

function resolveStorage(explicitStorage = null) {
  if (explicitStorage && typeof explicitStorage.getItem === 'function') {
    return explicitStorage;
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return fallbackStorage;
}

function canonicalizeValue(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value === undefined ? null : value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  const sorted = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) {
      sorted[key] = canonicalizeValue(value[key]);
    }
  }
  return sorted;
}

function canonicalJson(value) {
  return JSON.stringify(canonicalizeValue(value));
}

function emitOutboxEvent(detail = {}) {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(OUTBOX_CHANGED_EVENT, { detail }));
    } catch {
      // non-fatal in older headless environments
    }
  }
}

function normalizeVenueKey(venueId) {
  const clean = String(venueId ?? '').trim();
  if (!clean) throw new Error('Venue ID Is Required For Offline Desk/Cage State');
  return clean;
}

function sanitizeCachedMember(raw, targetVenueId) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.venue_id !== undefined && raw.venue_id !== null && String(raw.venue_id) !== String(targetVenueId)) {
    return null;
  }
  const id = raw.id !== undefined && raw.id !== null ? String(raw.id).trim() : '';
  if (!id) return null;
  const firstName = String(raw.first_name || '').trim().slice(0, 80);
  const lastName = String(raw.last_name || '').trim().slice(0, 80);
  const fullName = String(raw.name || [firstName, lastName].filter(Boolean).join(' ')).trim().slice(0, 140);
  return {
    id,
    venue_id: targetVenueId,
    first_name: firstName,
    last_name: lastName,
    name: fullName,
    member_number: String(raw.member_number || '').trim().slice(0, 48),
    qr_code: String(raw.qr_code || '').trim().slice(0, 96),
    membership_tier: String(raw.membership_tier || 'standard').trim().slice(0, 40),
    membership_status: String(raw.membership_status || 'active').trim().toLowerCase().slice(0, 32),
    is_banned: Boolean(raw.is_banned || String(raw.membership_status || '').toLowerCase() === 'banned'),
    is_suspended: Boolean(raw.is_suspended || String(raw.membership_status || '').toLowerCase() === 'suspended'),
    is_self_excluded: Boolean(raw.is_self_excluded || raw.self_excluded),
    time_balance_minutes: Math.max(0, Math.trunc(Number(raw.time_balance_minutes) || 0)),
    comp_balance: Math.round((Math.max(0, Number(raw.comp_balance) || 0)) * 100) / 100,
  };
}

/**
 * Stores a bounded, PII-minimized member lookup snapshot for a single venue.
 */
export function cacheVenueMembersSnapshot(venueId, members = [], opts = {}) {
  const vKey = normalizeVenueKey(venueId);
  const storage = resolveStorage(opts.storage);
  const maxMembers = Math.max(1, Math.min(10000, Number(opts.maxMembers) || MAX_CACHED_MEMBERS_PER_VENUE));
  const ttlMs = Math.max(60_000, Number(opts.ttlMs) || DEFAULT_MEMBER_CACHE_TTL_MS);
  const nowMs = Number(opts.nowMs) || Date.now();

  const seen = new Set();
  const sanitized = [];
  for (const raw of Array.isArray(members) ? members : []) {
    const clean = sanitizeCachedMember(raw, vKey);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    sanitized.push(clean);
    if (sanitized.length >= maxMembers) break;
  }

  const envelope = {
    venue_id: vKey,
    cached_at_ms: nowMs,
    ttl_ms: ttlMs,
    truncated: Array.isArray(members) && members.length > sanitized.length,
    count: sanitized.length,
    members: sanitized,
  };

  storage.setItem(`${MEMBER_CACHE_PREFIX}${vKey}`, JSON.stringify(envelope));
  return envelope;
}

export function getVenueMembersCacheMeta(venueId, opts = {}) {
  try {
    const vKey = normalizeVenueKey(venueId);
    const storage = resolveStorage(opts.storage);
    const raw = storage.getItem(`${MEMBER_CACHE_PREFIX}${vKey}`);
    if (!raw) return { cached: false, count: 0, expired: false, cached_at_ms: null };
    const parsed = JSON.parse(raw);
    const nowMs = Number(opts.nowMs) || Date.now();
    const expired = Number(parsed?.cached_at_ms) + Number(parsed?.ttl_ms || DEFAULT_MEMBER_CACHE_TTL_MS) < nowMs;
    return {
      cached: true,
      count: Array.isArray(parsed?.members) ? parsed.members.length : 0,
      expired,
      cached_at_ms: parsed?.cached_at_ms || null,
    };
  } catch {
    return { cached: false, count: 0, expired: false, cached_at_ms: null };
  }
}

/**
 * Searches the bounded offline member cache for `venueId` by `qr_code`, `member_number`, or `name`.
 */
export function searchOfflineCachedMembers(venueId, query = '', opts = {}) {
  const vKey = normalizeVenueKey(venueId);
  const storage = resolveStorage(opts.storage);
  const limit = Math.max(1, Math.min(100, Number(opts.limit) || 25));
  const nowMs = Number(opts.nowMs) || Date.now();
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];

  let parsed = null;
  try {
    const raw = storage.getItem(`${MEMBER_CACHE_PREFIX}${vKey}`);
    if (!raw) return [];
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  if (!parsed || String(parsed.venue_id) !== vKey || !Array.isArray(parsed.members)) {
    return [];
  }

  if (opts.enforceTtl !== false) {
    const expiresAt = Number(parsed.cached_at_ms || 0) + Number(parsed.ttl_ms || DEFAULT_MEMBER_CACHE_TTL_MS);
    if (expiresAt > 0 && nowMs > expiresAt) {
      return [];
    }
  }

  const tokens = q.split(/\s+/).filter(Boolean);
  const scored = [];

  for (const m of parsed.members) {
    if (!m || typeof m !== 'object') continue;
    const qr = String(m.qr_code || '').toLowerCase();
    const num = String(m.member_number || '').toLowerCase();
    const name = String(m.name || `${m.first_name || ''} ${m.last_name || ''}`).trim().toLowerCase();

    let rank = 0;
    if (qr && qr === q) rank = 100;
    else if (num && num === q) rank = 95;
    else if (num && num.startsWith(q)) rank = 80;
    else if (qr && qr.startsWith(q)) rank = 75;
    else if (name === q) rank = 90;
    else if (name.startsWith(q)) rank = 70;
    else if (tokens.length > 0 && tokens.every((tok) => name.includes(tok) || num.includes(tok))) rank = 55;

    if (rank > 0) {
      scored.push({ rank, member: m });
    }
  }

  scored.sort((a, b) => b.rank - a.rank || String(a.member.name).localeCompare(String(b.member.name)));
  return scored.slice(0, limit).map((s) => s.member);
}

function computeOutboxEntryHash(entry, prevHash) {
  return sha256HexSync(
    canonicalJson({
      venue_id: String(entry.venue_id),
      seq: Number(entry.seq),
      surface: String(entry.surface || 'desk'),
      action_type: String(entry.action_type),
      endpoint: String(entry.endpoint),
      method: String(entry.method || 'POST').toUpperCase(),
      idempotency_key: String(entry.idempotency_key),
      payload: entry.payload ?? {},
      created_at: String(entry.created_at),
      prev_hash: String(prevHash),
    }),
  );
}

export function verifyDeskCageOutboxChain(actions = []) {
  if (!Array.isArray(actions)) return { valid: false, brokenAtSeq: 0, reason: 'INVALID_QUEUE' };
  let expectedPrev = OUTBOX_GENESIS_HASH;
  for (let i = 0; i < actions.length; i += 1) {
    const item = actions[i];
    if (!item || typeof item !== 'object') {
      return { valid: false, brokenAtSeq: i + 1, reason: 'CORRUPT_ENTRY' };
    }
    if (item.prev_hash !== expectedPrev) {
      return { valid: false, brokenAtSeq: item.seq ?? i + 1, reason: 'PREV_HASH_MISMATCH' };
    }
    const recomputed = computeOutboxEntryHash(item, expectedPrev);
    if (item.entry_hash !== recomputed) {
      return { valid: false, brokenAtSeq: item.seq ?? i + 1, reason: 'ENTRY_HASH_TAMPERED' };
    }
    expectedPrev = item.entry_hash;
  }
  return { valid: true, headHash: expectedPrev, count: actions.length };
}

function rebuildOutboxChain(actions = []) {
  let prev = OUTBOX_GENESIS_HASH;
  return actions.map((item, idx) => {
    const next = {
      ...item,
      seq: idx + 1,
      prev_hash: prev,
    };
    next.entry_hash = computeOutboxEntryHash(next, prev);
    prev = next.entry_hash;
    return next;
  });
}

/**
 * Lists queued offline actions for a venue.
 */
export function listDeskCageOfflineActions(venueId, opts = {}) {
  const vKey = normalizeVenueKey(venueId);
  const storage = resolveStorage(opts.storage);
  try {
    const raw = storage.getItem(`${OUTBOX_QUEUE_PREFIX}${vKey}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    if (opts.surface) {
      const targetSurface = String(opts.surface).trim().toLowerCase();
      return parsed.filter((a) => String(a?.surface || '').toLowerCase() === targetSurface);
    }
    return parsed;
  } catch {
    return [];
  }
}

/**
 * Enqueues an offline desk or cage mutation into the venue's SHA-256 hash-chained outbox.
 */
export function enqueueDeskCageOfflineAction(
  {
    venueId,
    surface = 'desk',
    actionType,
    endpoint,
    method = 'POST',
    payload = {},
    idempotencyKey = null,
    actorStaffId = null,
    createdAt = null,
  } = {},
  opts = {},
) {
  const vKey = normalizeVenueKey(venueId);
  const cleanActionType = String(actionType || '').trim();
  const cleanEndpoint = String(endpoint || '').trim();
  if (!cleanActionType || !cleanEndpoint || !cleanEndpoint.startsWith('/')) {
    throw new Error('Valid actionType And Relative API Endpoint Are Required');
  }

  const storage = resolveStorage(opts.storage);
  const maxActions = Math.max(1, Math.min(1000, Number(opts.maxActions) || MAX_OUTBOX_ACTIONS_PER_VENUE));
  const existing = listDeskCageOfflineActions(vKey, { storage });
  const chainCheck = verifyDeskCageOutboxChain(existing);
  if (!chainCheck.valid) {
    throw new Error(`Offline Outbox Integrity Check Failed (${chainCheck.reason})`);
  }

  if (idempotencyKey) {
    const dup = existing.find((item) => item.idempotency_key === String(idempotencyKey).trim());
    if (dup) return dup;
  }

  if (existing.length >= maxActions) {
    throw new Error('Offline Outbox Queue Capacity Reached. Reconnect To Replay Queued Actions.');
  }

  const seq = existing.length + 1;
  const prevHash = existing.length > 0 ? existing[existing.length - 1].entry_hash : OUTBOX_GENESIS_HASH;
  const createdIso = createdAt ? String(createdAt) : new Date().toISOString();
  const cleanSurface = String(surface || 'desk').trim().toLowerCase();
  const cleanMethod = String(method || 'POST').trim().toUpperCase();

  const resolvedIdemKey = idempotencyKey
    ? String(idempotencyKey).trim()
    : `outbox-${vKey}-${seq}-${sha256HexSync(`${vKey}|${seq}|${cleanActionType}|${cleanEndpoint}|${createdIso}|${canonicalJson(payload)}`).slice(0, 20)}`;

  const draft = {
    id: `obx_${vKey}_${seq}_${resolvedIdemKey.slice(-10)}`,
    venue_id: vKey,
    seq,
    surface: cleanSurface,
    action_type: cleanActionType,
    endpoint: cleanEndpoint,
    method: cleanMethod,
    idempotency_key: resolvedIdemKey,
    actor_staff_id: actorStaffId ? String(actorStaffId) : null,
    payload: canonicalizeValue(payload ?? {}),
    created_at: createdIso,
    attempts: 0,
    last_error: null,
    prev_hash: prevHash,
  };
  draft.entry_hash = computeOutboxEntryHash(draft, prevHash);

  const nextQueue = [...existing, draft];
  storage.setItem(`${OUTBOX_QUEUE_PREFIX}${vKey}`, JSON.stringify(nextQueue));
  emitOutboxEvent({ venueId: vKey, count: nextQueue.length });
  return draft;
}

/**
 * Sequentially replays the SHA-256 hash-chained outbox for `venueId` with deterministic
 * `Idempotency-Key` headers. Fails closed if the hash chain was tampered with.
 */
export async function replayDeskCageOfflineOutbox(
  venueId,
  {
    fetchImpl = null,
    storage: explicitStorage = null,
    stopOnFailure = true,
  } = {},
) {
  const vKey = normalizeVenueKey(venueId);
  const storage = resolveStorage(explicitStorage);
  const queue = listDeskCageOfflineActions(vKey, { storage });
  if (queue.length === 0) {
    return { ok: true, replayed: 0, failed: 0, remaining: 0, results: [] };
  }

  const integrity = verifyDeskCageOutboxChain(queue);
  if (!integrity.valid) {
    return {
      ok: false,
      code: 'OUTBOX_CHAIN_TAMPERED',
      reason: integrity.reason,
      brokenAtSeq: integrity.brokenAtSeq,
      replayed: 0,
      failed: queue.length,
      remaining: queue.length,
      results: [],
    };
  }

  const fetcher = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (typeof fetcher !== 'function') {
    throw new Error('fetchImpl Is Required To Replay Offline Outbox');
  }

  const remainingItems = [...queue];
  const results = [];
  let replayed = 0;
  let failed = 0;

  for (let i = 0; i < queue.length; i += 1) {
    const item = queue[i];
    try {
      const bodyPayload = item.payload && typeof item.payload === 'object'
        ? { ...item.payload, idempotency_key: item.payload.idempotency_key || item.idempotency_key }
        : item.payload;

      const res = await fetcher(item.endpoint, {
        method: item.method || 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': item.idempotency_key,
          'X-Idempotency-Key': item.idempotency_key,
        },
        body: JSON.stringify(bodyPayload),
      });

      let json = null;
      if (res && typeof res.json === 'function') {
        try { json = await res.json(); } catch { json = null; }
      }

      const status = Number(res?.status || 0);
      const accepted = Boolean(res?.ok) || (status === 409 && json?.replayed === true);

      if (accepted) {
        replayed += 1;
        const idx = remainingItems.findIndex((r) => r.id === item.id);
        if (idx >= 0) remainingItems.splice(idx, 1);
        results.push({ id: item.id, idempotency_key: item.idempotency_key, ok: true, status });
      } else {
        failed += 1;
        const errText = (typeof json?.error === 'string' ? json.error : json?.error?.message) || `HTTP ${status}`;
        const idx = remainingItems.findIndex((r) => r.id === item.id);
        if (idx >= 0) {
          remainingItems[idx] = {
            ...remainingItems[idx],
            attempts: Number(remainingItems[idx].attempts || 0) + 1,
            last_error: errText,
          };
        }
        results.push({ id: item.id, idempotency_key: item.idempotency_key, ok: false, status, error: errText });
        if (stopOnFailure) break;
      }
    } catch (err) {
      failed += 1;
      const errText = err?.message || 'Network Replay Error';
      const idx = remainingItems.findIndex((r) => r.id === item.id);
      if (idx >= 0) {
        remainingItems[idx] = {
          ...remainingItems[idx],
          attempts: Number(remainingItems[idx].attempts || 0) + 1,
          last_error: errText,
        };
      }
      results.push({ id: item.id, idempotency_key: item.idempotency_key, ok: false, status: 0, error: errText });
      if (stopOnFailure) break;
    }
  }

  if (remainingItems.length === 0) {
    storage.removeItem(`${OUTBOX_QUEUE_PREFIX}${vKey}`);
  } else {
    const reAnchored = rebuildOutboxChain(remainingItems);
    storage.setItem(`${OUTBOX_QUEUE_PREFIX}${vKey}`, JSON.stringify(reAnchored));
  }
  emitOutboxEvent({ venueId: vKey, count: remainingItems.length });

  return {
    ok: failed === 0,
    replayed,
    failed,
    remaining: remainingItems.length,
    results,
  };
}

/**
 * Purges offline member lookup cache and queued outbox state on logout or venue switch.
 * When `venueId` is null/omitted or `'all'`, purges every venue's offline state.
 */
export function purgeOfflineDeskCageState(venueId = null, opts = {}) {
  const storage = resolveStorage(opts.storage);
  const includeOutbox = opts.includeOutbox !== false;
  let removedKeys = 0;

  if (venueId !== null && venueId !== undefined && String(venueId).trim() !== '' && String(venueId).trim() !== 'all') {
    const vKey = String(venueId).trim();
    if (storage.getItem(`${MEMBER_CACHE_PREFIX}${vKey}`) !== null) removedKeys += 1;
    storage.removeItem(`${MEMBER_CACHE_PREFIX}${vKey}`);
    if (includeOutbox) {
      if (storage.getItem(`${OUTBOX_QUEUE_PREFIX}${vKey}`) !== null) removedKeys += 1;
      storage.removeItem(`${OUTBOX_QUEUE_PREFIX}${vKey}`);
      emitOutboxEvent({ venueId: vKey, count: 0 });
    }
    return { purged: true, removedKeys };
  }

  const keysToDelete = [];
  const len = Number(storage.length) || 0;
  for (let i = 0; i < len; i += 1) {
    const k = typeof storage.key === 'function' ? storage.key(i) : null;
    if (!k) continue;
    if (k.startsWith(MEMBER_CACHE_PREFIX) || (includeOutbox && k.startsWith(OUTBOX_QUEUE_PREFIX))) {
      keysToDelete.push(k);
    }
  }
  for (const k of keysToDelete) {
    storage.removeItem(k);
    removedKeys += 1;
  }
  emitOutboxEvent({ venueId: 'all', count: 0 });
  return { purged: true, removedKeys };
}
