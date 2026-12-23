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
