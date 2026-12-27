/**
 * Automated 2-Hour Rathole Prevention & Minimum Re-Entry Stack Lock
 * Phase 3 Wave 2 - Item #11
 *
 * Prevents players from cashing out a winning cash-game stack and re-entering
 * the same game/stakes within the active lock window (default 120 minutes) for
 * less than their departing stack, unless an authorized floor/manager override
 * with a non-empty audit reason is supplied.
 */

export const DEFAULT_RATHOLE_LOCK_MINUTES = 120;
export const MIN_RATHOLE_LOCK_MINUTES = 15;
export const MAX_RATHOLE_LOCK_MINUTES = 1440;
export const RATHOLE_OVERRIDE_ROLES = Object.freeze(['owner', 'manager', 'admin', 'dualrate', 'floor']);

export function normalizeRatholeGameType(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

export function normalizeRatholeStakes(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\$/g, '')
    .replace(/\s+/g, '');
}

export function clampRatholeLockMinutes(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_RATHOLE_LOCK_MINUTES;
  return Math.min(MAX_RATHOLE_LOCK_MINUTES, Math.max(MIN_RATHOLE_LOCK_MINUTES, Math.round(n)));
}

/**
 * Compute departure + expiry timestamps for a rathole lock window.
 */
export function computeRatholeLockWindow({
  departedAtIso = null,
  lockMinutes = DEFAULT_RATHOLE_LOCK_MINUTES,
  nowMs = Date.now(),
} = {}) {
  const safeMinutes = clampRatholeLockMinutes(lockMinutes);
  const parsedDeparted = departedAtIso ? Date.parse(String(departedAtIso)) : NaN;
  const baseMs = Number.isFinite(parsedDeparted) ? parsedDeparted : Number(nowMs) || Date.now();
  const expiresMs = baseMs + safeMinutes * 60_000;

  return {
    departed_at: new Date(baseMs).toISOString(),
    expires_at: new Date(expiresMs).toISOString(),
    lock_minutes: safeMinutes,
    remaining_ms: Math.max(0, expiresMs - (Number(nowMs) || baseMs)),
  };
}

/**
 * Evaluate a player's cash-game buy-in attempt against active rathole locks.
 */
export function evaluateRatholeBuyinAttempt({
  activeLocks = [],
  gameType = '',
  stakes = '',
  requestedBuyinCents = 0,
  tableMaxBuyinCents = null,
  capAtTableMax = false,
  managerOverride = null,
  nowMs = Date.now(),
} = {}) {
  const targetGame = normalizeRatholeGameType(gameType);
  const targetStakes = normalizeRatholeStakes(stakes);
  const evalNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const requestedCents = Math.max(0, Math.round(Number(requestedBuyinCents) || 0));

  const matchingLocks = (Array.isArray(activeLocks) ? activeLocks : []).filter((lock) => {
    if (!lock || typeof lock !== 'object') return false;
    if (lock.consumed_at) return false;
    if (lock.override_by_staff_id) return false;
    const expMs = Date.parse(String(lock.expires_at || ''));
    if (!Number.isFinite(expMs) || expMs <= evalNow) return false;
    if (targetGame && normalizeRatholeGameType(lock.game_type) !== targetGame) return false;
    if (targetStakes && normalizeRatholeStakes(lock.stakes) !== targetStakes) return false;
    return Number(lock.departing_stack_cents) > 0;
  });

  if (matchingLocks.length === 0) {
    return {
      allowed: true,
      overridden: false,
      required_min_buyin_cents: 0,
      shortfall_cents: 0,
      lock_id: null,
      expires_at: null,
      reason: 'NO_ACTIVE_RATHOLE_LOCK',
    };
  }

  matchingLocks.sort(
    (a, b) => (Number(b.departing_stack_cents) || 0) - (Number(a.departing_stack_cents) || 0),
  );
  const governingLock = matchingLocks[0];
  const departingStackCents = Math.max(0, Math.round(Number(governingLock.departing_stack_cents) || 0));

  const maxCapCents = Number(tableMaxBuyinCents);
  const requiredMinCents =
    capAtTableMax === true && Number.isFinite(maxCapCents) && maxCapCents > 0
      ? Math.min(departingStackCents, Math.round(maxCapCents))
      : departingStackCents;

  if (managerOverride && typeof managerOverride === 'object') {
    const role = String(managerOverride.role || '').trim().toLowerCase();
    const overrideReason = String(managerOverride.reason || '').trim();
    const staffId = managerOverride.staffId || managerOverride.staff_id || null;
    if (staffId && RATHOLE_OVERRIDE_ROLES.includes(role) && overrideReason.length >= 3) {
      return {
        allowed: true,
        overridden: true,
        required_min_buyin_cents: requiredMinCents,
        departing_stack_cents: departingStackCents,
        shortfall_cents: 0,
        lock_id: governingLock.id || null,
        expires_at: governingLock.expires_at || null,
        override_by_staff_id: staffId,
        override_reason: overrideReason,
        reason: 'MANAGER_OVERRIDE_APPROVED',
      };
    }
  }

  if (requestedCents < requiredMinCents) {
    return {
      allowed: false,
      overridden: false,
      required_min_buyin_cents: requiredMinCents,
      departing_stack_cents: departingStackCents,
      shortfall_cents: requiredMinCents - requestedCents,
      lock_id: governingLock.id || null,
      expires_at: governingLock.expires_at || null,
      reason: 'RATHOLE_LOCK_ACTIVE',
    };
  }

  return {
    allowed: true,
    overridden: false,
    required_min_buyin_cents: requiredMinCents,
    departing_stack_cents: departingStackCents,
    shortfall_cents: 0,
    lock_id: governingLock.id || null,
    expires_at: governingLock.expires_at || null,
    reason: 'MEETS_RATHOLE_FLOOR',
  };
}
