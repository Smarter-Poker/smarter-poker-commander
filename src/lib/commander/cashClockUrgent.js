// Callers supply their already-adjusted displayed seconds, not the API snapshot.
/**
 * @param {{ has_time_clock?: boolean, session_status?: string, status?: string } | null | undefined} player
 * @param {number} seconds
 * @param {string | undefined} [status]
 * @returns {boolean}
 */
export function cashClockUrgent(player, seconds, status = player?.session_status || player?.status) {
  return player?.has_time_clock === true
    && Number.isFinite(seconds) && seconds > 0 && seconds <= 10
    && status !== 'paused' && status !== 'meal_break';
}
