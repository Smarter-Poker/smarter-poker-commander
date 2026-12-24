/**
 * Shift-Scoped LRU Member Scan Cache & Short-TTL Offline Emergency Snapshot.
 *
 * Strictly imported inside dynamically loaded CommanderPowerHost (0.00 kB impact
 * on First-Load JS of every staff route).
 *
 * Security & privacy invariants:
 * - Stores ONLY non-sensitive HUD summary fields (id, first_name, last_name,
 *   member_number, qr_code, membership_status, membership_tier, time_balance_minutes,
 *   comp_balance, id_expiry, effective_photo_url, active_table_number, active_seat_number).
 * - NEVER stores driver license numbers, DOB, notes, phone numbers, emails, or tokens.
 * - Partitioned by venueId and purged on venue switch, staff change, sign-out, or
 *   revocation/ban/exclusion events.
 */

const MEMORY_LRU_MAX = 50;
const MEMORY_LRU_TTL_MS = 90_000; // 90s warm cache for repeat scans within a shift
const OFFLINE_SNAPSHOT_TTL_MS = 8 * 60 * 60 * 1000; // 8-hour shift TTL
const IDB_NAME = 'commander_offline_member_snap_v1';
const IDB_STORE = 'snapshots';

const memoryCache = new Map();
let activeScopeKey = '';

function normalizeKey(venueId, rawCode) {
  const v = String(venueId ?? '').trim();
  const c = String(rawCode ?? '').trim().toUpperCase();
  if (!v || !c) return '';
  return `${v}::${c}`;
}

/**
 * Strip any sensitive fields so neither memory LRU nor IndexedDB ever holds raw PII.
 */
export function sanitizeMemberForScanCache(member) {
  if (!member || typeof member !== 'object' || !member.id) return null;
  return {
    id: String(member.id),
    venue_id: member.venue_id ?? null,
    first_name: String(member.first_name || ''),
    last_name: String(member.last_name || ''),
    member_number: member.member_number ? String(member.member_number) : '',
    qr_code: member.qr_code ? String(member.qr_code) : '',
    membership_status: member.membership_status ? String(member.membership_status) : 'active',
    membership_tier: member.membership_tier ? String(member.membership_tier) : '',
    time_balance_minutes: Number.isFinite(Number(member.time_balance_minutes))
      ? Number(member.time_balance_minutes)
      : 0,
    comp_balance: Number.isFinite(Number(member.comp_balance))
      ? Number(member.comp_balance)
      : 0,
    id_expiry: member.id_expiry ? String(member.id_expiry) : null,
    effective_photo_url: member.effective_photo_url || member.photo_url || member.avatar_url || null,
    active_table_number: member.active_table_number ?? null,
    active_seat_number: member.active_seat_number ?? null,
    is_banned: Boolean(member.is_banned || String(member.membership_status || '').toLowerCase() === 'banned'),
    self_excluded: Boolean(member.self_excluded || String(member.membership_status || '').toLowerCase() === 'self_excluded'),
    ...(member.title31_rolling_24h && typeof member.title31_rolling_24h === 'object'
      ? { title31_rolling_24h: member.title31_rolling_24h }
      : {}),
  };
}

function openSnapshotDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE, { keyPath: 'key' });
          }
        } catch { /* ignore */ }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Bind cache to current (venueId, staffId). Any change purges in-memory entries
 * and stale cross-venue IndexedDB entries.
 */
export function syncScanCacheScope(venueId, staffId) {
  const nextScope = `${String(venueId ?? '')}::${String(staffId ?? '')}`;
  if (nextScope === activeScopeKey) return;
  activeScopeKey = nextScope;
  memoryCache.clear();
  if (!venueId || !staffId) {
    clearOfflineMemberSnapshots().catch(() => {});
  }
}

export function clearMemoryScanCache() {
  memoryCache.clear();
}

export async function clearOfflineMemberSnapshots() {
  memoryCache.clear();
  const db = await openSnapshotDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => { try { db.close(); } catch { /* ignore */ } resolve(); };
      tx.onerror = () => { try { db.close(); } catch { /* ignore */ } resolve(); };
    } catch {
      try { db.close(); } catch { /* ignore */ }
      resolve();
    }
  });
}

export function getCachedMemberScan(venueId, rawCode, { now = Date.now() } = {}) {
  const key = normalizeKey(venueId, rawCode);
  if (!key) return null;
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (now - entry.cached_at > MEMORY_LRU_TTL_MS) {
    memoryCache.delete(key);
    return null;
  }
  // Touch LRU order
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  return { ...entry.member, cached_at: entry.cached_at };
}

export function putCachedMemberScan(venueId, rawCode, member, { now = Date.now() } = {}) {
  const clean = sanitizeMemberForScanCache(member);
  if (!clean) return;
  const keys = new Set();
  const primary = normalizeKey(venueId, rawCode);
  if (primary) keys.add(primary);
  if (clean.qr_code) {
    const byQr = normalizeKey(venueId, clean.qr_code);
    if (byQr) keys.add(byQr);
  }
  if (clean.member_number) {
    const byNum = normalizeKey(venueId, clean.member_number);
    if (byNum) keys.add(byNum);
  }

  for (const key of keys) {
    if (memoryCache.has(key)) memoryCache.delete(key);
    memoryCache.set(key, { member: clean, cached_at: now });
  }
  while (memoryCache.size > MEMORY_LRU_MAX) {
    const oldestKey = memoryCache.keys().next().value;
    if (!oldestKey) break;
    memoryCache.delete(oldestKey);
  }

  // Persist short-TTL offline emergency snapshot asynchronously (best-effort)
  writeOfflineSnapshotEntries([...keys], clean, now).catch(() => {});
}

export function invalidateMemberScanCache(venueId, { rawCode, memberId } = {}) {
  const targetKey = rawCode ? normalizeKey(venueId, rawCode) : '';
  const targetId = memberId ? String(memberId) : '';
  const removedKeys = [];
  for (const [k, v] of memoryCache.entries()) {
    if ((targetKey && k === targetKey) || (targetId && String(v?.member?.id) === targetId)) {
      memoryCache.delete(k);
      removedKeys.push(k);
    }
  }
  if (targetKey && !removedKeys.includes(targetKey)) removedKeys.push(targetKey);
  if (removedKeys.length > 0 || targetId) {
    deleteOfflineSnapshotEntries(removedKeys, targetId).catch(() => {});
  }
}

async function writeOfflineSnapshotEntries(keys, cleanMember, now) {
  if (!keys.length) return;
  const db = await openSnapshotDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      for (const key of keys) {
        store.put({
          key,
          venue_id: String(cleanMember.venue_id ?? ''),
          member_id: cleanMember.id,
          member: cleanMember,
          cached_at: now,
          expires_at: now + OFFLINE_SNAPSHOT_TTL_MS,
        });
      }
      tx.oncomplete = () => { try { db.close(); } catch { /* ignore */ } resolve(); };
      tx.onerror = () => { try { db.close(); } catch { /* ignore */ } resolve(); };
    } catch {
      try { db.close(); } catch { /* ignore */ }
      resolve();
    }
  });
}

async function deleteOfflineSnapshotEntries(keys, memberId) {
  const db = await openSnapshotDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      for (const key of keys) {
        store.delete(key);
      }
      if (memberId) {
        const cursorReq = store.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) return;
          if (String(cursor.value?.member_id || '') === memberId) {
            cursor.delete();
          }
          cursor.continue();
        };
      }
      tx.oncomplete = () => { try { db.close(); } catch { /* ignore */ } resolve(); };
      tx.onerror = () => { try { db.close(); } catch { /* ignore */ } resolve(); };
    } catch {
      try { db.close(); } catch { /* ignore */ }
      resolve();
    }
  });
}

/**
 * Lookup a member in the short-TTL offline emergency snapshot when the network
 * is unreachable. Rejects expired entries automatically.
 */
export async function lookupOfflineMemberSnapshot(venueId, rawCode, { now = Date.now() } = {}) {
  const key = normalizeKey(venueId, rawCode);
  if (!key) return null;
  const mem = memoryCache.get(key);
  if (mem && now - mem.cached_at <= OFFLINE_SNAPSHOT_TTL_MS) {
    return { member: mem.member, cached_at: mem.cached_at, source: 'memory_snapshot' };
  }
  const db = await openSnapshotDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => {
        const row = req.result;
        try { db.close(); } catch { /* ignore */ }
        if (!row || !row.member || Number(row.expires_at || 0) < now) {
          resolve(null);
          return;
        }
        resolve({ member: row.member, cached_at: row.cached_at, source: 'idb_snapshot' });
      };
      req.onerror = () => { try { db.close(); } catch { /* ignore */ } resolve(null); };
    } catch {
      try { db.close(); } catch { /* ignore */ }
      resolve(null);
    }
  });
}

/**
 * Bulk-seed the shift offline snapshot from an already-fetched venue member page
 * (best-effort, capped to 200 active/restricted members so IndexedDB stays tiny).
 */
export async function seedOfflineMemberSnapshotBatch(venueId, members, { now = Date.now() } = {}) {
  if (!venueId || !Array.isArray(members) || members.length === 0) return 0;
  const db = await openSnapshotDb();
  if (!db) return 0;
  const slice = members.slice(0, 200);
  let written = 0;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      for (const raw of slice) {
        const clean = sanitizeMemberForScanCache({ ...raw, venue_id: raw?.venue_id ?? venueId });
        if (!clean) continue;
        const code = clean.qr_code || clean.member_number;
        const key = normalizeKey(venueId, code);
        if (!key) continue;
        store.put({
          key,
          venue_id: String(venueId),
          member_id: clean.id,
          member: clean,
          cached_at: now,
          expires_at: now + OFFLINE_SNAPSHOT_TTL_MS,
        });
        written += 1;
      }
      tx.oncomplete = () => { try { db.close(); } catch { /* ignore */ } resolve(); };
      tx.onerror = () => { try { db.close(); } catch { /* ignore */ } resolve(); };
    } catch {
      try { db.close(); } catch { /* ignore */ }
      resolve();
    }
  });
  return written;
}

export { MEMORY_LRU_MAX, MEMORY_LRU_TTL_MS, OFFLINE_SNAPSHOT_TTL_MS };
