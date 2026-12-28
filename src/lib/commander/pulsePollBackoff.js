/**
 * Adaptive Fallback HTTP Poll Backoff Governor (P4-05).
 *
 * Scales background fallback HTTP polling intervals up 4x when the venue's
 * Supabase Realtime pulse subscription is healthy (and 6x when the document is
 * hidden), snapping back immediately to `baseMs` when Realtime disconnects.
 */

/**
 * @typedef {object} AdaptivePollIntervalParams
 * @property {number} [baseMs=15000] - Baseline fast fallback polling interval in milliseconds
 * @property {boolean} [realtimeConnected=false] - True when Realtime pulse subscription is healthy/live
 * @property {boolean} [hidden=false] - True when `document.hidden` is active
 * @property {number} [minMs=2000] - Minimum floor interval in milliseconds
 * @property {number} [connectedMultiplier=4] - Multiplier applied when Realtime is connected and tab is visible
 * @property {number} [hiddenMultiplier=6] - Multiplier applied when Realtime is connected and tab is hidden
 */

/**
 * Compute the effective fallback HTTP polling interval in milliseconds.
 *
 * @param {AdaptivePollIntervalParams} [params]
 * @returns {number}
 */
export function computeAdaptivePollIntervalMs({
  baseMs = 15000,
  realtimeConnected = false,
  hidden = false,
  minMs = 2000,
  connectedMultiplier = 4,
  hiddenMultiplier = 6,
} = {}) {
  const safeMinMs = Number.isFinite(Number(minMs)) && Number(minMs) > 0
    ? Math.trunc(Number(minMs))
    : 2000;
  const rawBase = Number(baseMs);
  const safeBaseMs = Number.isFinite(rawBase) && rawBase > 0
    ? Math.max(safeMinMs, Math.trunc(rawBase))
    : safeMinMs;

  if (!realtimeConnected) {
    return safeBaseMs;
  }

  const safeConnMult = Number.isFinite(Number(connectedMultiplier)) && Number(connectedMultiplier) >= 1
    ? Number(connectedMultiplier)
    : 4;
  const safeHiddenMult = Number.isFinite(Number(hiddenMultiplier)) && Number(hiddenMultiplier) >= 1
    ? Number(hiddenMultiplier)
    : 6;

  const multiplier = hidden ? safeHiddenMult : safeConnMult;
  return Math.max(safeMinMs, Math.round(safeBaseMs * multiplier));
}

export default {
  computeAdaptivePollIntervalMs,
};
