/**
 * Supabase Realtime Broadcast client for instant cage-to-tablet & cross-table sync.
 *
 * Subscribes to channel `commander-table-sync-${venueId}` for `'table_sync'`
 * broadcast events emitted by registration, seating, verification, remote revoke,
 * and fleet power-mode APIs.
 *
 * - Coalesces rapid bursts of routine table_sync events with a 200ms debounce
 * - Delivers urgent control events (`device_revoked`, `fleet_power_mode`) immediately
 * - Reports connection status via `opts.onStatusChange('live' | 'polling' | 'offline')`
 * - Returns a clean unsubscribe function that cancels any pending timer and removes the channel.
 */

export const TABLE_SYNC_EVENT = 'table_sync';
export const DEFAULT_TABLE_SYNC_DEBOUNCE_MS = 200;

const IMMEDIATE_EVENT_TYPES = new Set(['device_revoked', 'fleet_power_mode']);
const HEARTBEAT_DEVICE_ID_RE = /^paired-[^-]+-table-\d+-v\d+-([a-zA-Z0-9_-]{4,64})-\d+$/;

export function tableSyncChannelName(venueId) {
  return `commander-table-sync-${venueId}`;
}

function decodeBase64UrlSegment(segment) {
  if (typeof segment !== 'string' || !segment) return null;
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const b64 = normalized + '='.repeat(padLen);
    if (typeof atob === 'function') {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      if (typeof TextDecoder === 'function') {
        return new TextDecoder().decode(bytes);
      }
      return bin;
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(b64, 'base64').toString('utf8');
    }
    return null;
  } catch {
    return null;
  }
}

function normalizeDeviceId(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const hb = HEARTBEAT_DEVICE_ID_RE.exec(trimmed);
  return hb ? hb[1] : trimmed;
}

/**
 * Safely base64url-decode the first dot-separated JSON payload of a stored
 * Commander device credential (never throws) and return the local device /
 * pairing ID string, or null when missing or malformed.
 */
export function extractLocalDeviceId(rawCredential) {
  if (typeof rawCredential !== 'string') return null;
  const trimmed = rawCredential.trim();
  if (!trimmed) return null;
  const firstSegment = trimmed.split('.')[0];
  if (!firstSegment) return null;
  const decoded = decodeBase64UrlSegment(firstSegment);
  if (!decoded) return null;
  try {
    const payload = JSON.parse(decoded);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const rawId = payload.pairing_id || payload.did || payload.device_id || payload.deviceId || payload.d || null;
    return typeof rawId === 'string' && rawId.trim() ? rawId.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Targeted `device_revoked` matcher (fail-closed):
 *  (a) When `payload.device_id` is non-empty: matches ONLY when `localDeviceId`
 *      is non-empty and matches `payload.device_id` (never wipes another healthy tablet).
 *  (b) When `payload.device_id` is absent/null and `payload.table_number` is set:
 *      matches ONLY when `Number(payload.table_number) === Number(tableNumber)`.
 *  (c) When both `device_id` and `table_number` are absent/null: returns `false`
 *      unless the server explicitly flags a venue-wide unpair (`scope === 'venue'` or `all_devices === true`).
 */
export function matchesDeviceRevokePayload(payload, { tableNumber, localDeviceId } = {}) {
  if (!payload || typeof payload !== 'object') return false;
  const rawTargetDevice = typeof payload.device_id === 'string' ? payload.device_id.trim() : '';
  if (rawTargetDevice) {
    const normLocal = normalizeDeviceId(localDeviceId);
    const normTarget = normalizeDeviceId(rawTargetDevice);
    return Boolean(normLocal && normTarget && normLocal === normTarget);
  }
  const hasEventTable = payload.table_number !== null && payload.table_number !== undefined && String(payload.table_number).trim() !== '';
  if (hasEventTable) {
    const hasLocalTable = tableNumber !== null && tableNumber !== undefined && String(tableNumber).trim() !== '';
    if (!hasLocalTable) return false;
    const eventTable = Number(payload.table_number);
    const targetTable = Number(tableNumber);
    return Number.isFinite(eventTable) && Number.isFinite(targetTable) && eventTable === targetTable;
  }
  if (payload.scope === 'venue' || payload.all_devices === true) {
    return true;
  }
  return false;
}

/**
 * Targeted `fleet_power_mode` matcher:
 *  - Subset `table_numbers` array: matches ONLY tables in the subset.
 *  - Single `table_number`: matches ONLY that table.
 *  - Neither set: explicit venue-wide fleet dim/wake (`true`).
 */
export function matchesFleetPowerPayload(payload, tableNumber) {
  if (!payload || typeof payload !== 'object') return false;
  const hasLocalTable = tableNumber !== null && tableNumber !== undefined && String(tableNumber).trim() !== '';
  const targetTable = hasLocalTable ? Number(tableNumber) : NaN;
  if (payload.table_numbers != null) {
    if (!Array.isArray(payload.table_numbers) || !Number.isInteger(targetTable) || targetTable < 1) return false;
    return payload.table_numbers.some(n => (typeof n === 'number' || typeof n === 'string') && Number(n) === targetTable);
  }
  const hasEventTable = payload.table_number !== null && payload.table_number !== undefined && String(payload.table_number).trim() !== '';
  if (hasEventTable) {
    const eventTable = Number(payload.table_number);
    return Number.isFinite(eventTable) && Number.isFinite(targetTable) && eventTable === targetTable;
  }
  return true;
}

export function matchesTableSyncPayload(payload, tableNumber) {
  if (!payload || payload.table_number === null || payload.table_number === undefined || payload.table_number === '') {
    return true;
  }
  if (tableNumber === null || tableNumber === undefined || tableNumber === '') {
    return true;
  }
  const eventTable = Number(payload.table_number);
  const targetTable = Number(tableNumber);
  return Number.isFinite(eventTable) && Number.isFinite(targetTable) && eventTable === targetTable;
}

function resolveFallbackStatus() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'offline';
  }
  return 'polling';
}

/**
 * Subscribe a table display to Realtime Broadcast table sync events.
 *
 * @param {object|null} supabase - Browser Supabase client
 * @param {string|number|null} venueId - Venue ID
 * @param {string|number|null} tableNumber - Table number (or null for all venue tables)
 * @param {(payload: object) => void} onEvent - Handler receiving full broadcast payload
 * @param {{ debounceMs?: number, onStatusChange?: (status: 'live' | 'polling' | 'offline') => void }} [opts]
 * @returns {() => void} Clean unsubscribe function
 */
export function subscribeTableSync(supabase, venueId, tableNumber, onEvent, opts = {}) {
  const onStatusChange = typeof opts?.onStatusChange === 'function' ? opts.onStatusChange : null;
  const emitStatus = (nextStatus) => {
    if (!onStatusChange) return;
    try {
      onStatusChange(nextStatus);
    } catch {
      /* ignore listener errors */
    }
  };

  const vid = venueId === null || venueId === undefined ? '' : String(venueId).trim();
  if (!supabase || typeof supabase.channel !== 'function' || !vid || typeof onEvent !== 'function') {
    emitStatus(resolveFallbackStatus());
    return () => {};
  }

  const debounceMs = Number.isFinite(opts?.debounceMs) && opts.debounceMs >= 0
    ? opts.debounceMs
    : DEFAULT_TABLE_SYNC_DEBOUNCE_MS;

  let active = true;
  let debounceTimer = null;
  let latestPayload = null;

  const deliver = (payload) => {
    if (!active) return;
    try {
      onEvent(payload || {});
    } catch (err) {
      console.warn('[tabletBroadcastClient] onEvent error:', err?.message || err);
    }
  };

  const channel = supabase
    .channel(tableSyncChannelName(vid))
    .on('broadcast', { event: TABLE_SYNC_EVENT }, (message) => {
      if (!active) return;
      const rawPayload = message && typeof message === 'object' && 'payload' in message
        ? message.payload
        : message;
      const payload = rawPayload && typeof rawPayload === 'object' ? rawPayload : {};

      // Deliver urgent device control signals immediately with zero debounce delay
      // so subscribers can enforce device-scoped and subset-scoped targeting locally.
      const evtType = String(payload.event_type || payload.reason || '');
      if (evtType && IMMEDIATE_EVENT_TYPES.has(evtType)) {
        deliver(payload);
        return;
      }

      if (!matchesTableSyncPayload(payload, tableNumber)) return;

      latestPayload = payload;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (!active) return;
        deliver(latestPayload);
      }, debounceMs);
    });

  if (channel && typeof channel.subscribe === 'function') {
    channel.subscribe((status) => {
      if (!active) return;
      if (status === 'SUBSCRIBED') {
        emitStatus('live');
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        emitStatus(resolveFallbackStatus());
      }
    });
  }

  return function unsubscribe() {
    if (!active) return;
    active = false;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    try {
      if (typeof supabase.removeChannel === 'function') {
        supabase.removeChannel(channel);
      } else if (channel && typeof channel.unsubscribe === 'function') {
        channel.unsubscribe();
      }
    } catch {
      /* ignore channel teardown errors */
    }
  };
}

export default subscribeTableSync;
