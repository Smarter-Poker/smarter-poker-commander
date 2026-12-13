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

export function tableSyncChannelName(venueId) {
  return `commander-table-sync-${venueId}`;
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
      if (!matchesTableSyncPayload(payload, tableNumber)) return;

      // Deliver urgent device control signals immediately with zero debounce delay
      if (payload.event_type && IMMEDIATE_EVENT_TYPES.has(String(payload.event_type))) {
        deliver(payload);
        return;
      }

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
