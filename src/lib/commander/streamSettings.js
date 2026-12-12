/**
 * Stream settings checks shared by the Streaming page and its tests.
 * The server (pages/api/streaming/[tableId]/config.js) accepts a delay of 0
 * to 120 minutes and lets only owner, manager and admin turn the hole-card
 * security lock off. The form says so before Save instead of after.
 */
export const STREAM_DELAY_MAX_MINUTES = 120;
export const STREAM_LOCK_MIN_DELAY_MINUTES = 15;
export const LOCK_OFF_ROLES = Object.freeze(['owner', 'manager', 'admin']);

/** '' when the typed delay can be saved, otherwise the reason it cannot. */
export function streamDelayError(input, lockActive = false) {
  const text = String(input ?? '').trim();
  if (!/^\d+$/.test(text)) return 'Enter A Whole Number Of Minutes For The Stream Delay.';
  const minutes = Number(text);
  if (minutes > STREAM_DELAY_MAX_MINUTES) return 'Stream Delay Must Be Between 0 And 120 Minutes.';
  if (lockActive && minutes < STREAM_LOCK_MIN_DELAY_MINUTES) {
    return 'Hole-Card Security Lock Requires At Least 15 Minutes Delay.';
  }
  return '';
}

export function canDisableHoleCardLock(role) {
  return LOCK_OFF_ROLES.includes(String(role || '').toLowerCase());
}

/**
 * What Start Stream sends. A table with no saved settings is started with
 * what its card shows (no platforms, the shown delay), not with a platform
 * nobody chose. The route keeps saved settings for a table that has them.
 */
export function startStreamBody(venueId, stream) {
  const s = stream && typeof stream === 'object' ? stream : {};
  return {
    venue_id: venueId,
    platforms: Array.isArray(s.platforms) ? s.platforms : [],
    delay_minutes: s.delay_minutes ?? STREAM_LOCK_MIN_DELAY_MINUTES,
    overlay_config: s.overlay_config && typeof s.overlay_config === 'object' && !Array.isArray(s.overlay_config)
      ? s.overlay_config
      : {}
  };
}

// With no tournament in the URL the overlay finds the room's event itself.
// It used to look once, on load: a browser source opened before the event
// existed said "No Active Tournament Found" until someone reloaded it.
export const AUTO_DETECT_RETRY_MS = 30000;

/** The event an auto-detecting overlay shows: live first, then upcoming. */
export function pickOverlayTournament(tournaments) {
  const list = Array.isArray(tournaments) ? tournaments : [];
  const statusOf = (t) => String(t?.status || '').toLowerCase();
  return (
    list.find((t) => ['running', 'final_table', 'paused', 'break', 'hand_for_hand'].includes(statusOf(t))) ||
    list.find((t) => ['registering', 'registration', 'scheduled'].includes(statusOf(t))) ||
    list[0] ||
    null
  );
}
