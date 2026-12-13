/**
 * Cross-Tab Auth Sync Helper
 *
 * Broadcasts and subscribes to security-sensitive auth transitions ('logout'
 * and 'override_ended') across all open browser tabs on the same origin.
 *
 * Uses BroadcastChannel when available AND mirrors to localStorage so Safari
 * and WebView instances receive the native `storage` event reliably.
 * Pure, SSR-safe, private-mode-safe, with self-tab echo suppression and
 * deduplication across both transport layers.
 */

export const AUTH_SYNC_CHANNEL = 'commander_auth_sync';
export const AUTH_SYNC_STORAGE_KEY = 'commander_auth_sync_event';

const VALID_TYPES = new Set(['logout', 'override_ended']);
const MAX_SEEN_EVENTS = 64;

function generateTabId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* ignore */
  }
  return `tab_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export const AUTH_SYNC_TAB_ID = generateTabId();

let lastSentTs = 0;

function nextMonotonicTs() {
  const now = Date.now();
  lastSentTs = now > lastSentTs ? now : lastSentTs + 1;
  return lastSentTs;
}

function resolveBroadcastChannelCtor() {
  try {
    if (typeof BroadcastChannel === 'function') return BroadcastChannel;
  } catch {
    /* ignore */
  }
  try {
    if (typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function') {
      return window.BroadcastChannel;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function parseEventPayload(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return typeof raw === 'object' ? raw : null;
}

/**
 * Broadcast an auth sync event ('logout' | 'override_ended') to all other tabs.
 * Posts via BroadcastChannel when available AND writes to localStorage so
 * Safari / older WebViews also fire the `storage` event.
 * Never throws (SSR-safe and private-mode-safe).
 */
export function broadcastAuthSyncEvent(type) {
  if (!VALID_TYPES.has(type)) return null;
  if (typeof window === 'undefined') return null;

  const payload = {
    type,
    ts: nextMonotonicTs(),
    sender: AUTH_SYNC_TAB_ID,
  };

  const BC = resolveBroadcastChannelCtor();
  if (BC) {
    let channel = null;
    try {
      channel = new BC(AUTH_SYNC_CHANNEL);
      channel.postMessage(payload);
    } catch {
      /* BroadcastChannel unavailable or blocked */
    } finally {
      if (channel) {
        try { channel.close(); } catch { /* ignore */ }
      }
    }
  }

  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
      localStorage.setItem(AUTH_SYNC_STORAGE_KEY, JSON.stringify(payload));
    }
  } catch {
    /* private mode or storage quota exceeded */
  }

  return payload;
}

/**
 * Subscribe to cross-tab auth sync events via both BroadcastChannel and
 * window `storage` events. Ignores events from this same tab and deduplicates
 * duplicate deliveries (by `ts` + `type`) arriving across both transports.
 *
 * Returns an idempotent unsubscribe function that cleanly closes the channel
 * and removes the `storage` listener.
 */
export function subscribeAuthSyncEvents(handler) {
  if (typeof handler !== 'function' || typeof window === 'undefined') {
    return () => {};
  }

  const seen = new Set();

  const rememberAndCheckDup = (key) => {
    if (seen.has(key)) return true;
    seen.add(key);
    if (seen.size > MAX_SEEN_EVENTS) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    return false;
  };

  const dispatch = (raw) => {
    const msg = parseEventPayload(raw);
    if (!msg || !VALID_TYPES.has(msg.type)) return;
    if (msg.sender && msg.sender === AUTH_SYNC_TAB_ID) return;

    const dedupKey = `${msg.type}:${msg.ts ?? ''}`;
    if (rememberAndCheckDup(dedupKey)) return;

    try {
      handler(msg);
    } catch {
      /* isolate subscriber errors */
    }
  };

  let channel = null;
  const BC = resolveBroadcastChannelCtor();
  if (BC) {
    try {
      channel = new BC(AUTH_SYNC_CHANNEL);
      channel.onmessage = (event) => {
        dispatch(event?.data);
      };
    } catch {
      channel = null;
    }
  }

  const onStorage = (event) => {
    if (!event || event.key !== AUTH_SYNC_STORAGE_KEY || !event.newValue) return;
    dispatch(event.newValue);
  };

  let listeningStorage = false;
  try {
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('storage', onStorage);
      listeningStorage = true;
    }
  } catch {
    listeningStorage = false;
  }

  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    if (channel) {
      try { channel.onmessage = null; } catch { /* ignore */ }
      try { channel.close(); } catch { /* ignore */ }
      channel = null;
    }
    if (listeningStorage) {
      try { window.removeEventListener('storage', onStorage); } catch { /* ignore */ }
      listeningStorage = false;
    }
  };
}
