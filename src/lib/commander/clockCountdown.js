// One deadline per running level. Network latency varies between reads.
// Small sampling differences must not move the visible second boundary.
export function countdownDeadline(previous, level, remainingMs, receivedAt, oneWayMs) {
  const deadline = receivedAt + remainingMs - oneWayMs;
  if (previous?.level === level && Math.abs(previous.deadline - deadline) < 500) return previous;
  return { level, deadline };
}

const NOT_STARTED = new Set(['scheduled', 'registration', 'registering']);

/**
 * Seconds until an event's scheduled start, held at 0 once it passes: the clock
 * waits there for staff to press Start. Null once started, or with no start time.
 */
export function clockStartsInSeconds(tournament, clockState, nowMs) {
  if (!NOT_STARTED.has(tournament?.status) || clockState?.status === 'running' || clockState?.isRunning || clockState?.levelStartedAt) return null;
  const startMs = Date.parse(tournament.scheduled_start || '');
  if (!Number.isFinite(startMs) || !(nowMs > 0)) return null;
  return Math.max(0, Math.ceil((startMs - nowMs) / 1000));
}

export function countdownTick(deadline, now) {
  const remaining = Math.max(0, deadline - now);
  const seconds = Math.ceil(remaining / 1000);
  return { seconds, delay: seconds ? remaining - (seconds - 1) * 1000 : 1000 };
}

// A paired TV may receive no staff tournament row. Keep its current index
// and schedule from the same clock response, including the break rows.
export function pairedClockTournament(listing, feed) {
  const live = feed?.tournament || {};
  const merged = { ...live, ...listing };
  for (const key of ['current_level', 'players_remaining', 'total_chips_in_play', 'average_stack', 'status']) {
    if (live[key] != null) merged[key] = live[key];
  }
  if (Array.isArray(feed?.blindStructure) && feed.blindStructure.length) {
    merged.blind_structure = feed.blindStructure.map(row => ({
      ...row, small_blind: row.smallBlind, big_blind: row.bigBlind,
      small_bet: row.smallBet, big_bet: row.bigBet, bring_in: row.bringIn,
      is_break: Boolean(row.isBreak), is_dinner_break: Boolean(row.isDinnerBreak),
      is_day_break: Boolean(row.isDayBreak), color_up: row.colorUp,
    }));
  }
  return merged;
}

export function clockVoiceRequested(query, saved) {
  if (query === '0' || query === 'false') return false;
  return query === '1' || query === 'true' || saved !== false;
}
