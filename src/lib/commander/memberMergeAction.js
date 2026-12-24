/**
 * When the Merge button may send (2026-12-18): a reason of at least 3
 * characters (the database function's own rule), the "cannot be undone"
 * confirmation ticked, and no request already in flight.
 */
export function mergeRequestReady({ reason, confirmed, busy } = {}) {
  return String(reason || '').trim().length >= 3 && confirmed === true && !busy;
}
