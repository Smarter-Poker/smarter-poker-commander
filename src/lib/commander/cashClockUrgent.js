// Callers supply their already-adjusted displayed seconds, not the API snapshot.
export function cashClockUrgent(player, seconds, status = player?.session_status || player?.status) {
  return player?.has_time_clock === true
    && Number.isFinite(seconds) && seconds > 0 && seconds <= 10
    && status !== 'paused' && status !== 'meal_break';
}
