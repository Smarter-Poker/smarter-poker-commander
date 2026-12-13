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
 * and tears down cleanly on unmount so 24-hour soak tests remain leak-free.
 */
import { useEffect, useRef, useState } from 'react';
import { supabase } from '../supabase';
import { broadcastSync, listenBroadcast } from '../broadcastSync';

export const TV_REALTIME_EVENTS = Object.freeze([
  'takeover',
  'emergency',
  'config',
  'high_hand',
  'dealer_rotation',
  'force_reload',
  'identify',
]);

export const TV_REALTIME_DEBOUNCE_MS = 500;
const LOCAL_BROADCAST_CHANNEL = 'commander-tv-realtime';
const LOCAL_PAIR_CHANNEL = 'commander-tv-pair-realtime';

/** Canonical Supabase Realtime broadcast channel name for a venue's Wall TVs. */
export function tvVenueChannelName(venueId) {
  const id = String(venueId ?? '').trim();
  return id ? `commander-tv-venue-${id}` : '';
}

/** Canonical Supabase Realtime broadcast channel name for a pending /tv pairing code. */
export function tvPairChannelName(pairCode) {
  const code = String(pairCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  return code.length === 6 ? `commander-tv-pair-${code}` : '';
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

function subscribeVenueChannel(venueId, listener, onStatus) {
  const key = String(venueId ?? '').trim();
  if (!key) return () => {};

  let entry = venueChannels.get(key);
  if (!entry) {
    entry = {
      channel: null,
      listeners: new Set(),
      statusWatchers: new Set(),
      connected: false,
    };
    venueChannels.set(key, entry);

    if (supabase && typeof supabase.channel === 'function') {
      try {
        const ch = supabase.channel(tvVenueChannelName(key), {
          config: { broadcast: { self: false, ack: true } },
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
          const isSub = status === 'SUBSCRIBED';
          entry.connected = isSub;
          entry.statusWatchers.forEach((w) => {
            try { w(isSub); } catch { /* ignore */ }
          });
        });
        entry.channel = ch;
      } catch {
        entry.channel = null;
      }
    }
  }

  entry.listeners.add(listener);
  if (typeof onStatus === 'function') {
    entry.statusWatchers.add(onStatus);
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
      if (current.channel && supabase && typeof supabase.removeChannel === 'function') {
        try { supabase.removeChannel(current.channel); } catch { /* ignore */ }
      }
      current.channel = null;
      venueChannels.delete(key);
    }
  };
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

  if (supabase && typeof supabase.channel === 'function') {
    try {
      const tempChannel = supabase.channel(tvVenueChannelName(key), {
        config: { broadcast: { self: false, ack: true } },
      });
      let cleanedUp = false;
      const cleanupTempChannel = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        if (typeof supabase.removeChannel === 'function') {
          try { supabase.removeChannel(tempChannel); } catch { /* ignore */ }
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
      return true;
    } catch { /* ignore */ }
  }

  return true;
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

/**
 * Emit a zero-secret wake-up signal for a pending /tv pairing code so the TV
 * claims its minted device credential in <300ms instead of waiting for the 3s poll.
 * Carries NO credentials or tokens — only `{ pair_code, ts }`.
 */
export function broadcastPairClaim(pairCode) {
  const code = String(pairCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const channelName = tvPairChannelName(code);
  if (!channelName) return false;

  const envelope = { pair_code: code, ts: Date.now() };
  try {
    broadcastSync(LOCAL_PAIR_CHANNEL, envelope);
  } catch { /* ignore browser channel restriction */ }

  if (supabase && typeof supabase.channel === 'function') {
    try {
      const tempChannel = supabase.channel(channelName, {
        config: { broadcast: { self: false, ack: true } },
      });
      let cleanedUp = false;
      const cleanupTempChannel = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        if (typeof supabase.removeChannel === 'function') {
          try { supabase.removeChannel(tempChannel); } catch { /* ignore */ }
        }
      };
      tempChannel.subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          Promise.resolve()
            .then(() => tempChannel.send({ type: 'broadcast', event: 'paired', payload: envelope }))
            .catch(() => { /* ignore transport failure */ })
            .finally(cleanupTempChannel);
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          cleanupTempChannel();
        }
      });
    } catch { /* ignore */ }
  }
  return true;
}

/**
 * React hook for /tv to wake immediately when staff claims its 6-character code.
 * Existing 3s HTTP polling remains active as resilient fallback.
 */
export function useTvPairRealtime(pairCode, onClaimed, { enabled = true } = {}) {
  const onClaimedRef = useRef(onClaimed);
  onClaimedRef.current = onClaimed;

  useEffect(() => {
    const code = String(pairCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    const channelName = tvPairChannelName(code);
    if (!enabled || !channelName) return undefined;

    const triggerClaim = () => {
      try { onClaimedRef.current?.(); } catch { /* isolate callback error */ }
    };

    const unsubLocal = listenBroadcast(LOCAL_PAIR_CHANNEL, (msg) => {
      if (!msg || String(msg.pair_code || '').toUpperCase() !== code) return;
      if (msg.ts && Date.now() - Number(msg.ts) > 15000) return;
      triggerClaim();
    });

    let sbChannel = null;
    if (supabase && typeof supabase.channel === 'function') {
      try {
        sbChannel = supabase.channel(channelName, {
          config: { broadcast: { self: false, ack: true } },
        });
        sbChannel.on('broadcast', { event: 'paired' }, () => {
          triggerClaim();
        });
        sbChannel.subscribe();
      } catch {
        sbChannel = null;
      }
    }

    return () => {
      unsubLocal();
      if (sbChannel && supabase && typeof supabase.removeChannel === 'function') {
        try { supabase.removeChannel(sbChannel); } catch { /* ignore */ }
      }
    };
  }, [pairCode, enabled]);
}

export default useTvRealtime;
