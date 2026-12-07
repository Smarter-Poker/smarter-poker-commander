/**
 * Who goes onto the string next - one rule for the server's push and both
 * displays on the Dealer Rotation screen (wave-2 QA D-10). The board and the
 * push-string panel each had their own rule and showed two different "Next In"
 * dealers at the same moment. Pure, no imports.
 *
 * Rule: a dealer who is not dealing and not on break or off duty goes first,
 * longest rested first; otherwise the longest-resting dealer on break, never
 * the dealer who is about to go to break. Rest is measured from the break start
 * when there is one, else from the end of the dealer's last down.
 */
export function dealerRestScore(dealer, lastEndedMs) {
  if (dealer?.break_started_at) {
    const ts = new Date(dealer.break_started_at).getTime();
    if (Number.isFinite(ts)) return ts;
  }
  const n = Number(lastEndedMs);
  return Number.isFinite(n) ? n : 0;
}

function lastEndedFor(lastEnded, id) {
  if (!lastEnded) return 0;
  if (typeof lastEnded.get === 'function') return lastEnded.get(String(id)) || 0;
  return lastEnded[String(id)] || 0;
}

export function pickIncomingDealer({ dealers, dealingIds, goingToBreakId = null, lastEnded = null }) {
  const dealing = dealingIds instanceof Set ? dealingIds : new Set((dealingIds || []).map(String));
  const free = (Array.isArray(dealers) ? dealers : []).filter((d) => d && d.is_active !== false && !dealing.has(String(d.id)));
  const byRest = (a, b) => dealerRestScore(a, lastEndedFor(lastEnded, a.id)) - dealerRestScore(b, lastEndedFor(lastEnded, b.id));
  const onDeck = free.filter((d) => d.current_status !== 'off_duty' && d.current_status !== 'on_break').sort(byRest);
  if (onDeck.length) return onDeck[0];
  const onBreak = free
    .filter((d) => d.current_status === 'on_break' && (!goingToBreakId || String(d.id) !== String(goingToBreakId)))
    .sort(byRest);
  return onBreak[0] || null;
}
