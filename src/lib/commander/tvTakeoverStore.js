/**
 * Shared Venue Takeover & Emergency Store
 *
 * Deduplicates /api/commander/displays/takeover polling across TvTakeoverOverlay
 * and TvEmergencyOverlay on the same TV screen so mounting both overlays costs
 * only ONE 20-second poll and ONE Realtime subscription per venue tab.
 */
import { commanderFetchJSON } from './commanderFetch';
import { apiData, asArray } from './apiShape';

const POLL_INTERVAL_MS = 20000;
const stores = new Map();

function notify(entry) {
  const snap = entry.state;
  entry.subscribers.forEach((cb) => {
    try { cb(snap); } catch { /* isolate subscriber error */ }
  });
}

async function refreshVenue(key) {
  const entry = stores.get(key);
  if (!entry) return;
  if (entry.inFlight) return;

  const controller = new AbortController();
  entry.inFlight = controller;
  try {
    const json = await commanderFetchJSON(
      `/api/commander/displays/takeover?venue_id=${encodeURIComponent(key)}`,
      { signal: controller.signal }
    );
    if (!json?.success || !stores.has(key)) return;
    const d = apiData(json);
    const activeEmergency = d.active_emergency || d.emergency_notice || null;
    const activeTakeover = d.active_takeover || null;
    const reloadNonce = d.reload_nonce ? String(d.reload_nonce) : null;
    const displaySlides = asArray(d.display_slides).length > 0
      ? asArray(d.display_slides)
      : asArray(d.sponsor_slides);
    const rawBilingual = String(d.bilingual_tv_mode || 'off').trim().toLowerCase();
    const bilingualTvMode = ['off', 'rotate', 'dual'].includes(rawBilingual) ? rawBilingual : 'off';
    const rewardsLadder = d.rewards_ladder && typeof d.rewards_ladder === 'object' ? d.rewards_ladder : null;
    const activePaCallout = d.active_pa_callout || null;

    entry.state = {
      activeTakeover,
      activeEmergency,
      activePaCallout,
      reloadNonce,
      displaySlides,
      bilingualTvMode,
      rewardsLadder,
      loaded: true,
    };
    notify(entry);
  } catch (err) {
    if (err?.name !== 'AbortError') {
      // Non-fatal: keep last known state between polls
    }
  } finally {
    if (entry.inFlight === controller) {
      entry.inFlight = null;
    }
  }
}

/**
 * Trigger an immediate refresh for a venue (used on Realtime takeover/emergency signals).
 */
export function refreshTvTakeoverStore(venueId) {
  const key = String(venueId ?? '').trim();
  if (!key || !stores.has(key)) return;
  refreshVenue(key);
}

/**
 * Subscribe to the shared takeover + emergency + display_slides state for a venue.
 * Tears down interval and AbortController cleanly when the last subscriber unmounts.
 */
export function subscribeTvTakeoverStore(venueId, listener) {
  const key = String(venueId ?? '').trim();
  if (!key || typeof listener !== 'function') return () => {};

  let entry = stores.get(key);
  if (!entry) {
    entry = {
      subscribers: new Set(),
      timer: null,
      inFlight: null,
      state: {
        activeTakeover: null,
        activeEmergency: null,
        activePaCallout: null,
        reloadNonce: null,
        displaySlides: [],
        bilingualTvMode: 'off',
        rewardsLadder: null,
        loaded: false,
      },
    };
    stores.set(key, entry);
    refreshVenue(key);
    entry.timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      refreshVenue(key);
    }, POLL_INTERVAL_MS);
  }

  entry.subscribers.add(listener);
  if (entry.state.loaded) {
    try { listener(entry.state); } catch { /* ignore */ }
  }

  return () => {
    const current = stores.get(key);
    if (!current) return;
    current.subscribers.delete(listener);
    if (current.subscribers.size === 0) {
      if (current.timer) {
        clearInterval(current.timer);
        current.timer = null;
      }
      if (current.inFlight) {
        current.inFlight.abort();
        current.inFlight = null;
      }
      stores.delete(key);
    }
  };
}

export default {
  subscribeTvTakeoverStore,
  refreshTvTakeoverStore,
};
