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
 *
 * A dealer on a timed break-table break (`break_ends_at` still ahead, see
 * dealerBreakTable.js) is never picked: only a person can cut that break short.
 */
export function isOnTimedBreak(dealer, nowMs = Date.now()) {
  const ends = dealer?.current_status === 'on_break' && dealer.break_ends_at ? Date.parse(dealer.break_ends_at) : NaN;
  return Number.isFinite(ends) && ends > nowMs;
}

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
  const free = (Array.isArray(dealers) ? dealers : []).filter((d) => d && d.is_active !== false && !dealing.has(String(d.id)) && !isOnTimedBreak(d));
  const byRest = (a, b) => dealerRestScore(a, lastEndedFor(lastEnded, a.id)) - dealerRestScore(b, lastEndedFor(lastEnded, b.id));
  const onDeck = free.filter((d) => d.current_status !== 'off_duty' && d.current_status !== 'on_break').sort(byRest);
  if (onDeck.length) return onDeck[0];
  const onBreak = free
    .filter((d) => d.current_status === 'on_break' && (!goingToBreakId || String(d.id) !== String(goingToBreakId)))
    .sort(byRest);
  return onBreak[0] || null;
}

/**
 * Pure push-string verification helper.
 * When a dealer is currently dealing on table T_i of the ordered active string
 * `[T_1, T_2, ..., T_n]`, a normal push advances them to `T_{i+1}`.
 * If they scan into a different table than `T_{i+1}`, returns a human-readable warning
 * string; otherwise returns null.
 */
export function computePushStringMismatch({
  dealerId,
  dealerName,
  targetTableNumber,
  inUseTables = [],
  activeRotations = [],
}) {
  if (!dealerId || !Number.isFinite(Number(targetTableNumber))) return null;
  const targetNum = Number(targetTableNumber);
  const orderedNums = Array.from(
    new Set(
      (Array.isArray(inUseTables) ? inUseTables : [])
        .map((t) => Number(typeof t === 'object' ? t?.table_number : t))
        .filter((n) => Number.isFinite(n) && n > 0)
    )
  ).sort((a, b) => a - b);
  if (orderedNums.length < 2) return null;

  const currentRot = (Array.isArray(activeRotations) ? activeRotations : []).find(
    (r) => r && r.dealer_id && String(r.dealer_id) === String(dealerId) && !r.ended_at
  );
  if (!currentRot || currentRot.table_number == null) return null;
  const currentNum = Number(currentRot.table_number);
  if (!Number.isFinite(currentNum) || currentNum === targetNum) return null;

  const idx = orderedNums.indexOf(currentNum);
  if (idx === -1 || idx + 1 >= orderedNums.length) return null;
  const expectedTable = orderedNums[idx + 1];
  if (expectedTable === targetNum) return null;
  return `Push String Expected ${String(dealerName || 'Dealer').trim()} At Table ${expectedTable}`;
}

/**
 * Compute where the outgoing dealer goes next after being pushed off
 * `outgoingTableNumber` on the ordered active string `[T_1, ..., T_n]`.
 * Returns `{ label: 'Table X', tableNumber: X }` for the next table, or
 * `{ label: 'Break', tableNumber: null }` when leaving the last table in string.
 */
export function computeOutgoingDealerNextAssignment({ outgoingTableNumber, inUseTables = [] } = {}) {
  const outNum = Number(outgoingTableNumber);
  if (!Number.isFinite(outNum) || outNum < 1) return null;
  const orderedNums = Array.from(
    new Set(
      (Array.isArray(inUseTables) ? inUseTables : [])
        .map((t) => Number(typeof t === 'object' ? t?.table_number : t))
        .filter((n) => Number.isFinite(n) && n > 0)
    )
  ).sort((a, b) => a - b);
  if (orderedNums.length === 0) return null;
  const idx = orderedNums.indexOf(outNum);
  if (idx === -1) return null;
  if (idx + 1 < orderedNums.length) {
    const nextTable = orderedNums[idx + 1];
    return { label: `Table ${nextTable}`, tableNumber: nextTable };
  }
  return { label: 'Break', tableNumber: null };
}
