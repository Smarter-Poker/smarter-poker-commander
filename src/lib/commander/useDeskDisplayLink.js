/**
 * Staff side of the Counter Screen (2026-12-13).
 *
 * Owns this desk's pairing (code, paired, unpair) and the realtime link to
 * the paired iPad. Add Member calls publish(snapshot) as enrollment moves and
 * receives the player's replies through onResponse. With no iPad paired,
 * publish() is a no-op and nothing else changes in Add Member.
 *
 * Every snapshot goes through sanitizeDeskSnapshot inside the channel, so a
 * caller that passes a whole form still sends only allowlisted keys.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { commanderFetch } from './commanderFetch';
import { createDeskDisplayChannel, responseMatchesSession } from './deskDisplayMirror';

const DESK_ID_KEY = 'commander_desk_display_desk_id';
const PAIR_API = '/api/commander/desk-display/pair';
const PENDING_POLL_MS = 3000;
const PAIRED_POLL_MS = 60000;

function randomHex(bytes) {
  const out = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(out);
  return Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A stable id for this staff computer's desk (no personal data). */
export function readOrCreateDeskId() {
  if (typeof window === 'undefined') return null;
  try {
    const existing = window.localStorage.getItem(DESK_ID_KEY);
    if (existing && /^[A-Za-z0-9_-]{4,64}$/.test(existing)) return existing;
    const next = `desk-${randomHex(8)}`;
    window.localStorage.setItem(DESK_ID_KEY, next);
    return next;
  } catch {
    return null;
  }
}

async function readJson(res) {
  const body = await res.json().catch(() => null);
  if (res.ok && body && body.success !== false) return body.data || {};
  const e = body?.error;
  const msg = typeof e === 'string' ? e : e?.message;
  throw new Error(msg || `Request Failed (${res.status})`);
}

export default function useDeskDisplayLink({ enabled, venueId, sessionNonce, onResponse, deskLabel = 'Front Desk' }) {
  const [deskId, setDeskId] = useState(null);
  const [status, setStatus] = useState({ loaded: false, paired: false, pending: null, channelKey: null, error: '' });
  const [busy, setBusy] = useState(false);
  const [linkState, setLinkState] = useState('');
  const channelRef = useRef(null);
  const lastSnapshotRef = useRef(null);
  const onResponseRef = useRef(onResponse);
  onResponseRef.current = onResponse;
  const nonceRef = useRef(sessionNonce);
  nonceRef.current = sessionNonce;

  useEffect(() => {
    if (enabled && !deskId) setDeskId(readOrCreateDeskId());
  }, [enabled, deskId]);

  const refresh = useCallback(async () => {
    if (!deskId) return;
    try {
      const res = await commanderFetch(`${PAIR_API}?desk_id=${encodeURIComponent(deskId)}`);
      const data = await readJson(res);
      setStatus({
        loaded: true,
        paired: Boolean(data.paired),
        pending: data.pending || null,
        channelKey: data.paired ? data.channel_key || null : null,
        error: '',
      });
    } catch (err) {
      setStatus((prev) => ({ ...prev, loaded: true, error: err?.message || 'Could Not Check The Counter Screen' }));
    }
  }, [deskId]);

  useEffect(() => {
    if (!enabled || !deskId) return undefined;
    refresh();
    const every = status.pending && !status.paired ? PENDING_POLL_MS : PAIRED_POLL_MS;
    const timer = setInterval(refresh, every);
    return () => clearInterval(timer);
  }, [enabled, deskId, refresh, status.pending, status.paired]);

  const createCode = useCallback(async () => {
    if (!deskId) return;
    setBusy(true);
    try {
      const res = await commanderFetch(PAIR_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create_code', desk_id: deskId, desk_label: deskLabel }),
      });
      const data = await readJson(res);
      setStatus((prev) => ({ ...prev, loaded: true, pending: { code: data.code, expires_at: data.expires_at }, error: '' }));
    } catch (err) {
      setStatus((prev) => ({ ...prev, error: err?.message || 'Could Not Create A Pair Code' }));
    } finally {
      setBusy(false);
    }
  }, [deskId, deskLabel]);

  const unpair = useCallback(async () => {
    if (!deskId) return;
    setBusy(true);
    try {
      // Blank the iPad first, then revoke it.
      try { channelRef.current?.sendSnapshot({ mode: 'idle' }); } catch { /* ignore */ }
      const res = await commanderFetch(PAIR_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unpair', desk_id: deskId }),
      });
      await readJson(res);
      setStatus({ loaded: true, paired: false, pending: null, channelKey: null, error: '' });
    } catch (err) {
      setStatus((prev) => ({ ...prev, error: err?.message || 'Could Not Unpair The Counter Screen' }));
    } finally {
      setBusy(false);
    }
  }, [deskId]);

  // Realtime link, only while Add Member is open and an iPad is paired.
  const channelKey = enabled && status.paired ? status.channelKey : null;
  useEffect(() => {
    if (!channelKey || !venueId) return undefined;
    let channel = null;
    let cancelled = false;
    (async () => {
      let supabase = null;
      try {
        supabase = (await import('../supabase')).supabase;
      } catch {
        supabase = null;
      }
      if (cancelled) return;
      try {
        channel = createDeskDisplayChannel({
          venueId,
          channelKey,
          supabase,
          onStatus: (s) => setLinkState(s),
          onMessage: ({ event, payload }) => {
            if (event !== 'customer_response') return;
            if (payload.type === 'hello') {
              if (lastSnapshotRef.current) channel?.sendSnapshot(lastSnapshotRef.current);
              return;
            }
            if (!responseMatchesSession(payload, nonceRef.current)) return;
            if (typeof onResponseRef.current === 'function') onResponseRef.current(payload);
          },
        });
        channelRef.current = channel;
        if (lastSnapshotRef.current) channel.sendSnapshot(lastSnapshotRef.current);
      } catch {
        channelRef.current = null;
      }
    })();
    return () => {
      cancelled = true;
      if (channel) {
        // The counter goes back to the club welcome screen when the desk closes Add Member.
        try { channel.sendSnapshot({ mode: 'idle', venue_name: lastSnapshotRef.current?.venue_name || '' }); } catch { /* ignore */ }
        channel.close();
      }
      if (channelRef.current === channel) channelRef.current = null;
      lastSnapshotRef.current = null;
    };
  }, [channelKey, venueId]);

  const publish = useCallback((snapshot) => {
    lastSnapshotRef.current = snapshot;
    const ch = channelRef.current;
    if (!ch) return null;
    return ch.sendSnapshot(snapshot);
  }, []);

  return {
    deskId,
    loaded: status.loaded,
    paired: status.paired,
    pending: status.pending,
    error: status.error,
    linkState,
    busy,
    createCode,
    unpair,
    refresh,
    publish,
  };
}
