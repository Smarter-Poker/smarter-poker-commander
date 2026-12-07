/**
 * A floor call alert is loud for its first moments, then steps aside.
 *
 * The alert card stayed over the bottom of every screen until somebody
 * acknowledged it; on a phone it covered the content for as long as that took
 * (27 minutes on the review room). A new call still gets the full card. After
 * ninety seconds it folds into one small count that opens the Floor Calls
 * screen: still visible, no longer in the way.
 */
export const FULL_ALERT_MS = 90 * 1000;

export function splitUrgentCalls(calls, nowMs) {
  const fresh = [];
  const waiting = [];
  for (const call of Array.isArray(calls) ? calls : []) {
    const created = Date.parse(call?.created_at || '');
    const age = Number.isFinite(created) ? nowMs - created : Infinity;
    (age < FULL_ALERT_MS ? fresh : waiting).push(call);
  }
  const oldest = waiting.reduce((min, c) => {
    const t = Date.parse(c?.created_at || '');
    return Number.isFinite(t) && t < min ? t : min;
  }, Infinity);
  return { fresh, waiting, oldestWaitingAt: Number.isFinite(oldest) ? new Date(oldest).toISOString() : null };
}
