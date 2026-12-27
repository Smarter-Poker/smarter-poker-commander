/**
 * 16-Hour Rail Tablet Battery & Thermal Idle Governor (P3-29)
 *
 * Computes deterministic polling, screen-dimming, CSS-animation pause, and
 * 1Hz clock-throttle profiles for table-mounted iPads / Android rail tablets:
 *   - `active`:     Live game with seated players or recent touch (< idleThresholdMs)
 *   - `eco_idle`:   Empty or inactive table past `idleThresholdMs` (3 min default)
 *   - `deep_sleep`: Empty inactive/closed table past `2x idleThresholdMs`, or any
 *                   empty table untouched past `4x idleThresholdMs`
 */

export const DEFAULT_IDLE_THRESHOLD_MS = 180_000;
export const ACTIVE_POLL_INTERVAL_MS = 10_000;
export const ECO_IDLE_POLL_INTERVAL_MS = 30_000;
export const DEEP_SLEEP_POLL_INTERVAL_MS = 60_000;

const INACTIVE_TABLE_STATUSES = new Set(['inactive', 'closed', 'offline', 'maintenance']);

/**
 * Compute power & thermal governor profile for a rail tablet.
 *
 * @param {object} [params]
 * @param {number} [params.seatedCount=0]
 * @param {string} [params.tableStatus='']
 * @param {number} [params.lastInteractionMs=0]
 * @param {number} [params.nowMs=Date.now()]
 * @param {number} [params.idleThresholdMs=180000]
 */
export function computeTabletPowerProfile({
  seatedCount = 0,
  tableStatus = '',
  lastInteractionMs = 0,
  nowMs = Date.now(),
  idleThresholdMs = DEFAULT_IDLE_THRESHOLD_MS,
} = {}) {
  const count = Math.max(0, Number(seatedCount) || 0);
  const status = String(tableStatus || '').trim().toLowerCase();
  const threshold = Math.max(1_000, Number(idleThresholdMs) || DEFAULT_IDLE_THRESHOLD_MS);
  const lastTouch = Number(lastInteractionMs) || 0;
  const currentNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const idleElapsedMs = lastTouch > 0
    ? Math.max(0, currentNow - lastTouch)
    : threshold;

  const isTableInactive = INACTIVE_TABLE_STATUSES.has(status);
  const isEligibleForIdle = count === 0 || isTableInactive;

  // Live active game with seated players or recent touch stays at full 10s responsiveness
  if (!isEligibleForIdle || idleElapsedMs < threshold) {
    return {
      mode: 'active',
      pollIntervalMs: ACTIVE_POLL_INTERVAL_MS,
      dimOpacity: 0,
      pauseAnimations: false,
      throttleTimers: false,
      idleElapsedMs,
    };
  }

  const deepSleepDue =
    (count === 0 && isTableInactive && idleElapsedMs >= threshold * 2)
    || (count === 0 && idleElapsedMs >= threshold * 4);

  if (deepSleepDue) {
    return {
      mode: 'deep_sleep',
      pollIntervalMs: DEEP_SLEEP_POLL_INTERVAL_MS,
      dimOpacity: 0.72,
      pauseAnimations: true,
      throttleTimers: true,
      idleElapsedMs,
    };
  }

  return {
    mode: 'eco_idle',
    pollIntervalMs: ECO_IDLE_POLL_INTERVAL_MS,
    dimOpacity: 0.42,
    pauseAnimations: true,
    throttleTimers: true,
    idleElapsedMs,
  };
}

export default {
  DEFAULT_IDLE_THRESHOLD_MS,
  ACTIVE_POLL_INTERVAL_MS,
  ECO_IDLE_POLL_INTERVAL_MS,
  DEEP_SLEEP_POLL_INTERVAL_MS,
  computeTabletPowerProfile,
};
