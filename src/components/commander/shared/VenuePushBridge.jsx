/**
 * VenuePushBridge: the browser half of venue push (see src/lib/commander/venuePush.js).
 *
 * Subscribes to the venue's Realtime broadcast topic and relays each message
 * into the `commander-sync` BroadcastChannel that every useCommanderSync hook
 * already listens on. A screen therefore refetches within a moment of a change
 * made on ANY device at the venue, with no change to the screen itself. The
 * message names what changed and carries no data; each screen reloads through
 * its own authenticated calls. Renders nothing.
 */
import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { supabase } from '../../../lib/supabase';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { normalizeScreenPath, shouldRecordScreen } from '../../../lib/commander/screenUsage';

const SYNC_CHANNEL = 'commander-sync';
const RELAY_GAP_MS = 250;

function pickVenueId(value) {
  const n = Number(Array.isArray(value) ? value[0] : value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function resolveBridgeVenueId(query, storage) {
  const fromQuery = pickVenueId(query?.venue_id) || pickVenueId(query?.venueId) || pickVenueId(query?.venue);
  if (fromQuery) return fromQuery;
  try {
    const raw = storage?.getItem?.('commander_staff');
    return raw ? pickVenueId(JSON.parse(raw)?.venue_id) : null;
  } catch {
    return null;
  }
}

export function relayVenuePush(payload, lastSentByEntity, now = Date.now(), post) {
  const entities = Array.isArray(payload?.entities) ? payload.entities : [];
  let relayed = 0;
  for (const entity of entities) {
    if (typeof entity !== 'string' || !entity) continue;
    if (now - (lastSentByEntity.get(entity) || 0) < RELAY_GAP_MS) continue;
    lastSentByEntity.set(entity, now);
    post({ type: 'data-changed', entity, tabId: 'venue-push', ts: now });
    relayed += 1;
  }
  return relayed;
}

export default function VenuePushBridge() {
  const router = useRouter();

  // Screen usage (src/lib/commander/screenUsage.js): the first time this
  // device opens a screen each day, say so. Staff sessions only; best effort.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      if (!window.localStorage.getItem('commander_staff')) return;
      const screen = normalizeScreenPath(router.pathname);
      const today = new Date();
      const dayKey = `${today.getFullYear()}-${today.getMonth() + 1}-${today.getDate()}`;
      if (!shouldRecordScreen(window.localStorage, screen, dayKey)) return;
      commanderFetch('/api/commander/usage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ screen }),
      }).catch(() => {});
    } catch {
      // usage is never worth breaking a screen for
    }
  }, [router.pathname]);
  const queryVenue = router.query?.venue_id || router.query?.venueId || router.query?.venue || '';

  useEffect(() => {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return undefined;
    if (!supabase || typeof supabase.channel !== 'function') return undefined;
    const venueId = resolveBridgeVenueId(router.query, window.localStorage);
    if (!venueId) return undefined;

    const lastSent = new Map();
    const post = (message) => {
      try {
        const bc = new BroadcastChannel(SYNC_CHANNEL);
        bc.postMessage(message);
        bc.close();
      } catch { /* BroadcastChannel unavailable: polling still covers it */ }
    };

    const channel = supabase
      .channel(`venue-push-${venueId}`)
      .on('broadcast', { event: 'changed' }, (message) => {
        relayVenuePush(message?.payload, lastSent, Date.now(), post);
      });
    channel.subscribe();

    return () => {
      try { supabase.removeChannel(channel); } catch { /* already gone */ }
    };
    // Re-subscribe when the route's venue changes or the route itself changes
    // (a sign-in on the previous page may have just stored the staff venue).
  }, [queryVenue, router.pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}
