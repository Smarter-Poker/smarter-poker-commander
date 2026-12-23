/**
 * Which minutes of a table session the player has already paid for (2026-12-23).
 *
 * A member's allocated minutes come off the member card when the session
 * starts, and added minutes come off the card (or are bought in cash at the
 * table) when they are added. Those minutes are FUNDED: playing them costs
 * nothing more. Two kinds of minutes are only a time limit and are not funded:
 *  - minutes on a session with no member: there was no card to take them from;
 *  - +1 Hr on a pay-as-you-go member who holds no prepaid time
 *    (commander_session_time_adds.deducted = false).
 *
 * Browser-safe: the Time Billing page and every route that ends a session read
 * the same rule from here, so the screen and the bill cannot disagree.
 */
const whole = (value) => Math.max(0, Math.floor(Number(value) || 0));

export function fundedSessionMinutes(session, unfundedAdded = session?.unfunded_added_minutes) {
  if (!session?.member_id) return 0;
  const allocated = whole(session.time_allocated_minutes);
  const added = whole(session.time_added_minutes);
  return allocated + Math.max(0, added - whole(unfundedAdded));
}

/**
 * A funded session is never billed by the clock. Time played past the funded
 * minutes is not charged either: that is Close Day's rule, kept as it was.
 */
export function isPrepaidSession(session, unfundedAdded) {
  return fundedSessionMinutes(session, unfundedAdded) > 0;
}

/** Played time: the clock less every pause, finished or still running. */
export function billableElapsedMs(session, nowMs) {
  if (!session?.started_at) return 0;
  const startedMs = new Date(session.started_at).getTime();
  if (!Number.isFinite(startedMs)) return 0;
  const refMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const priorPausedMs = (Number(session.total_paused_minutes) || 0) * 60000;
  const openPausedMs = session.paused_at ? Math.max(0, refMs - new Date(session.paused_at).getTime()) : 0;
  return Math.max(0, refMs - startedMs - priorPausedMs - openPausedMs);
}

/** What a live session owes right now, as Stop will bill it: half hours, rounded up. */
export function liveSessionCharge(session, fallbackRate, nowMs) {
  if (isPrepaidSession(session)) return 0;
  const rate = Number(session?.rate_per_hour) || Number(fallbackRate) || 0;
  const hours = rate > 0 ? billableElapsedMs(session, nowMs) / 3600000 : 0;
  return hours > 0 ? Math.round((Math.ceil(hours * 2) / 2) * rate * 100) / 100 : 0;
}
