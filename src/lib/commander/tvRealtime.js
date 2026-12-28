/**
 * Instant <1s Realtime TV Sync
 *
 * Subscribes Wall TV screens to a single lightweight Supabase Realtime
 * broadcast channel (`commander-tv-venue-<venueId>`) plus same-browser
 * BroadcastChannel relay, listening for:
 *   takeover, emergency, config, high_hand, dealer_rotation, force_reload
 *
 * Debounces bursts at 500ms so rapid back-to-back events never storm APIs,
 * uses a ref-counted singleton channel per venue with zero extra polling timers,
 * loads `@supabase/supabase-js` asynchronously off the cold-boot path, and
 * tears down cleanly on unmount so 24-hour soak tests remain leak-free.
 */
import { useEffect, useRef, useState } from 'react';
import { broadcastSync, listenBroadcast } from '../broadcastSync';

let cachedSupabase = undefined;
let supabaseLoadPromise = null;

/** Test-only injection / reset hook for mocking the lazy Supabase client. */
export function __setTvRealtimeSupabaseForTests(client) {
  cachedSupabase = client;
  supabaseLoadPromise = client !== undefined ? Promise.resolve(client) : null;
}

function loadSupabaseClient() {
  if (cachedSupabase !== undefined) {
    return Promise.resolve(cachedSupabase);
  }
  if (!supabaseLoadPromise) {
    supabaseLoadPromise = import('../supabase')
      .then((mod) => {
        cachedSupabase = mod?.supabase || null;
        return cachedSupabase;
      })
      .catch(() => {
        cachedSupabase = null;
        supabaseLoadPromise = null;
        return null;
      });
  }
  return supabaseLoadPromise;
}

if (process.env.NODE_ENV === 'test') {
  loadSupabaseClient();
}

export const TV_REALTIME_EVENTS = Object.freeze([
  'takeover',
  'emergency',
  'config',
  'high_hand',
  'dealer_rotation',
  'force_reload',
  'identify',
  'seat_call',
  'must_move_call',
  'tournament_moment',
  'high_hand_celebration',
  'jackpot_hit',
  'commissioning_grid',
  'capture_proof',
  'calibrate',
  'test_audio',
  'hard_repair',
  'pa_callout',
]);

export const TV_REALTIME_DEBOUNCE_MS = 500;
const LOCAL_BROADCAST_CHANNEL = 'commander-tv-realtime';

/** Canonical Supabase Realtime broadcast channel name for a venue's Wall TVs. */
export function tvVenueChannelName(venueId) {
  const id = String(venueId ?? '').trim();
  return id ? `commander-tv-venue-${id}` : '';
}

/** True when a device-targeted Realtime payload (identify, commissioning_grid, capture_proof) targets this display. */
export function matchesIdentifyTarget(payload, deviceId) {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.all === true) return true;
  const target = String(payload.device_id || '').trim();
  if (!target) return true;
  return Boolean(deviceId) && target === String(deviceId).trim();
}

/**
 * Pure debounced trigger for coalescing rapid Realtime bursts into a single
 * board refresh. Always call cancel() on unmount to release pending timers.
 */
export function createDebouncedTvTrigger(onFire, debounceMs = TV_REALTIME_DEBOUNCE_MS) {
  const delay = Math.max(0, Number(debounceMs) || 0);
  let timer = null;
  let pendingEvents = new Set();
  let lastEvent = null;
  let lastPayload = null;

  function cancel() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pendingEvents.clear();
    lastEvent = null;
    lastPayload = null;
  }

  function trigger(event, payload = {}) {
    const cleanEvent = String(event || '').trim();
    if (cleanEvent) {
      pendingEvents.add(cleanEvent);
      lastEvent = cleanEvent;
    }
    lastPayload = payload || {};
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const batch = {
        event: lastEvent,
        payload: lastPayload,
        events: Array.from(pendingEvents),
      };
      pendingEvents.clear();
      lastEvent = null;
      lastPayload = null;
      if (typeof onFire === 'function') {
        onFire(batch);
      }
    }, delay);
  }

  return {
    trigger,
    cancel,
    isPending: () => timer !== null,
  };
}

// Ref-counted singleton venue broadcast channel registry.
// Zero custom reconnect timers: Supabase manages transport state and
// existing TV polling + useTvFreshness provide full offline fallback.
const venueChannels = new Map();

function attachChannelToEntry(key, entry, sb) {
  if (entry.disposed || venueChannels.get(key) !== entry || entry.channel) return;
  if (entry.listeners.size === 0 && entry.statusWatchers.size === 0) {
    entry.disposed = true;
    venueChannels.delete(key);
    return;
  }
  if (!sb || typeof sb.channel !== 'function') return;

  try {
    const ch = sb.channel(tvVenueChannelName(key), {
      config: { broadcast: { self: false } },
    });
    for (const evt of TV_REALTIME_EVENTS) {
      ch.on('broadcast', { event: evt }, (msg) => {
        const payload = msg?.payload && typeof msg.payload === 'object' ? msg.payload : {};
        entry.listeners.forEach((cb) => {
          try { cb(evt, payload); } catch { /* isolate listener error */ }
        });
      });
    }
    ch.subscribe((status) => {
      if (entry.disposed || venueChannels.get(key) !== entry) return;
      const isSub = status === 'SUBSCRIBED';
      const wasConnected = entry.connected;
      entry.connected = isSub;
      if (
        typeof window !== 'undefined' &&
        (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || (wasConnected && status === 'CLOSED'))
      ) {
        try {
          window.dispatchEvent(new CustomEvent('commander-tv-ws-reconnect', { detail: { venueId: key, status } }));
        } catch { /* ignore */ }
      }
      entry.statusWatchers.forEach((w) => {
        try { w(isSub); } catch { /* ignore */ }
      });
    });
    entry.channel = ch;
    entry.supabaseClient = sb;
  } catch {
    entry.channel = null;
  }
}

function subscribeVenueChannel(venueId, listener, onStatus) {
  const key = String(venueId ?? '').trim();
  if (!key) return () => {};

  let entry = venueChannels.get(key);
  const isNewEntry = !entry;
  if (!entry) {
    entry = {
      channel: null,
      supabaseClient: null,
      disposed: false,
      listeners: new Set(),
      statusWatchers: new Set(),
      connected: false,
    };
    venueChannels.set(key, entry);
  }

  entry.listeners.add(listener);
  if (typeof onStatus === 'function') {
    entry.statusWatchers.add(onStatus);
  }

  if (isNewEntry) {
    if (cachedSupabase !== undefined) {
      attachChannelToEntry(key, entry, cachedSupabase);
    } else {
      loadSupabaseClient().then((sb) => {
        attachChannelToEntry(key, entry, sb);
      });
    }
  }

  if (typeof onStatus === 'function') {
    try { onStatus(entry.connected); } catch { /* ignore */ }
  }

  return () => {
    const current = venueChannels.get(key);
    if (!current) return;
    current.listeners.delete(listener);
    if (typeof onStatus === 'function') {
      current.statusWatchers.delete(onStatus);
    }
    if (current.listeners.size === 0 && current.statusWatchers.size === 0) {
      current.disposed = true;
      const sb = current.supabaseClient || cachedSupabase;
      if (current.channel && sb && typeof sb.removeChannel === 'function') {
        try { sb.removeChannel(current.channel); } catch { /* ignore */ }
      }
      current.channel = null;
      current.supabaseClient = null;
      venueChannels.delete(key);
    }
  };
}

function dispatchOverTempChannel(sb, key, evt, envelope) {
  if (!sb || typeof sb.channel !== 'function') return;
  try {
    const tempChannel = sb.channel(tvVenueChannelName(key), {
      config: { broadcast: { self: false } },
    });
    let cleanedUp = false;
    const cleanupTempChannel = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (typeof sb.removeChannel === 'function') {
        try { sb.removeChannel(tempChannel); } catch { /* ignore */ }
      }
    };
    tempChannel.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        Promise.resolve()
          .then(() => tempChannel.send({ type: 'broadcast', event: evt, payload: envelope }))
          .catch(() => { /* ignore transport failure */ })
          .finally(cleanupTempChannel);
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        cleanupTempChannel();
      }
    });
  } catch { /* ignore */ }
}

/**
 * Emit a TV realtime signal for a venue over both the same-browser
 * BroadcastChannel and the Supabase Realtime broadcast channel.
 * Safe in offline and SSR environments; never throws.
 */
export function broadcastTvSignal(venueId, event, payload = {}) {
  const key = String(venueId ?? '').trim();
  const evt = String(event ?? '').trim();
  if (!key || !evt || !TV_REALTIME_EVENTS.includes(evt)) return false;

  const envelope = {
    ...(payload && typeof payload === 'object' ? payload : {}),
    venue_id: key,
    event: evt,
    ts: Date.now(),
  };

  try {
    broadcastSync(LOCAL_BROADCAST_CHANNEL, envelope);
  } catch { /* ignore browser channel restriction */ }

  const active = venueChannels.get(key);
  if (active?.channel && typeof active.channel.send === 'function') {
    try {
      active.channel.send({ type: 'broadcast', event: evt, payload: envelope });
      return true;
    } catch { /* ignore transport failure */ }
  }

  if (cachedSupabase !== undefined) {
    dispatchOverTempChannel(cachedSupabase, key, evt, envelope);
    return true;
  }

  loadSupabaseClient().then((sb) => {
    const latest = venueChannels.get(key);
    if (latest?.channel && typeof latest.channel.send === 'function') {
      try {
        latest.channel.send({ type: 'broadcast', event: evt, payload: envelope });
        return;
      } catch { /* fall through to temp channel */ }
    }
    dispatchOverTempChannel(sb, key, evt, envelope);
  });

  return true;
}

/**
 * Subscribe without React: one venue channel, shared with every other
 * subscriber on the page, plus the same-browser relay. Returns unsubscribe.
 */
export function subscribeTvSignals(venueId, events, onSignal) {
  const key = String(venueId ?? '').trim();
  if (!key || typeof onSignal !== 'function') return () => {};
  const debounced = createDebouncedTvTrigger((batch) => onSignal(batch));
  const handle = (evt, payload) => { if (events.includes(evt)) debounced.trigger(evt, payload); };
  const unsubSupabase = subscribeVenueChannel(key, handle);
  const unsubLocal = listenBroadcast(LOCAL_BROADCAST_CHANNEL, (msg) => {
    if (msg && String(msg.venue_id ?? '').trim() === key) handle(msg.event, msg);
  });
  return () => { debounced.cancel(); unsubLocal(); unsubSupabase(); };
}

/**
 * React hook for Wall TV screens to react to venue Realtime broadcast signals
 * within <1s, debounced at 500ms, with guaranteed timer and channel teardown.
 */
export function useTvRealtime(
  venueId,
  onSignal,
  {
    events = TV_REALTIME_EVENTS,
    debounceMs = TV_REALTIME_DEBOUNCE_MS,
    enabled = true,
  } = {}
) {
  const [connected, setConnected] = useState(false);
  const onSignalRef = useRef(onSignal);
  onSignalRef.current = onSignal;
  const eventsRef = useRef(events);
  eventsRef.current = events;

  useEffect(() => {
    const key = String(venueId ?? '').trim();
    if (!enabled || !key) {
      setConnected(false);
      return undefined;
    }

    const debounced = createDebouncedTvTrigger((batch) => {
      if (typeof document !== 'undefined' && document.hidden) return;
      onSignalRef.current?.(batch);
    }, debounceMs);

    const handleEvent = (evt, payload) => {
      const allowed = eventsRef.current;
      if (Array.isArray(allowed) && allowed.length > 0 && !allowed.includes(evt)) return;
      debounced.trigger(evt, payload);
    };

    const unsubSupabase = subscribeVenueChannel(key, handleEvent, setConnected);
    const unsubLocal = listenBroadcast(LOCAL_BROADCAST_CHANNEL, (msg) => {
      if (!msg || String(msg.venue_id ?? '').trim() !== key) return;
      if (msg.ts && Date.now() - Number(msg.ts) > 15000) return;
      handleEvent(msg.event, msg);
    });

    return () => {
      debounced.cancel();
      unsubLocal();
      unsubSupabase();
      setConnected(false);
    };
  }, [venueId, debounceMs, enabled]);

  return { connected };
}

export default useTvRealtime;
