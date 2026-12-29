/**
 * Tournament Late-Registration Auto-Lock & Color-Up Break Checklist (P7-08)
 *
 * Pure helpers shared by:
 *   - pages/api/tournaments/[id]/entries.js (fail-closed 409 LATE_REG_CLOSED guard)
 *   - pages/commander/td/[tournamentId]/clock.js (TD Clock late-reg countdown warning & color-up checklist)
 */

const CLOSED_STATUSES = new Set([
  'completed',
  'cancelled',
  'canceled',
  'final_table',
  'finished',
  'closed',
]);

const PRESTART_STATUSES = new Set([
  'scheduled',
  'registration',
  'registering',
  'upcoming',
  'draft',
]);

export const LATE_REG_WARNING_SECONDS = 600; // 10 minutes

/**
 * Evaluate whether late registration is locked, open, or inside the 10-minute warning window.
 *
 * @param {object} [params]
 * @param {number|string|null|undefined} [params.currentLevel] - 1-based current play level (0 if not started)
 * @param {number|string|null|undefined} [params.lateRegEndLevel] - Final play level during which late reg is permitted
 * @param {string|null|undefined} [params.status] - Tournament status
 * @param {number|string|null|undefined} [params.secondsRemainingInLevel] - Seconds remaining in current level
 * @returns {{ is_locked: boolean, reason: string, warning_under_10m: boolean, levels_remaining: number|null }}
 */
export function evaluateLateRegWindow({
  currentLevel = 0,
  lateRegEndLevel = null,
  status = 'running',
  secondsRemainingInLevel = null,
} = {}) {
  const normalizedStatus = String(status || '').trim().toLowerCase();

  if (CLOSED_STATUSES.has(normalizedStatus)) {
    return {
      is_locked: true,
      reason: 'TOURNAMENT_CLOSED',
      warning_under_10m: false,
      levels_remaining: 0,
    };
  }

  const endLevel =
    lateRegEndLevel === null || lateRegEndLevel === undefined || lateRegEndLevel === ''
      ? null
      : Number(lateRegEndLevel);

  if (PRESTART_STATUSES.has(normalizedStatus)) {
    return {
      is_locked: false,
      reason: 'REGISTRATION_OPEN',
      warning_under_10m: false,
      levels_remaining: endLevel !== null && Number.isFinite(endLevel) && endLevel > 0 ? Math.floor(endLevel) : null,
    };
  }

  if (endLevel === null || !Number.isFinite(endLevel) || endLevel <= 0) {
    return {
      is_locked: false,
      reason: 'NO_LATE_REG_LIMIT',
      warning_under_10m: false,
      levels_remaining: null,
    };
  }

  const curLevel = Number.isFinite(Number(currentLevel)) ? Math.max(0, Number(currentLevel)) : 0;
  const secs =
    secondsRemainingInLevel === null || secondsRemainingInLevel === undefined || secondsRemainingInLevel === ''
      ? null
      : Number(secondsRemainingInLevel);
  const validSecs = secs !== null && Number.isFinite(secs) ? Math.max(0, secs) : null;

  if (curLevel > endLevel || (curLevel === endLevel && validSecs === 0)) {
    return {
      is_locked: true,
      reason: 'LATE_REG_CLOSED',
      warning_under_10m: false,
      levels_remaining: 0,
    };
  }

  const levelsRemaining = Math.max(0, Math.floor(endLevel - curLevel));
  const warningUnder10m =
    levelsRemaining === 0 &&
    validSecs !== null &&
    validSecs > 0 &&
    validSecs <= LATE_REG_WARNING_SECONDS;

  return {
    is_locked: false,
    reason: warningUnder10m ? 'LATE_REG_CLOSING_SOON' : 'LATE_REG_OPEN',
    warning_under_10m: warningUnder10m,
    levels_remaining: levelsRemaining,
  };
}

/**
 * Build a deterministic Color-Up Break Checklist for the Tournament Director clock.
 *
 * @param {object} [params]
 * @param {Array<any>} [params.blindStructure] - Blind structure rows (levels and breaks)
 * @param {number} [params.currentLevel] - 0-based index into blindStructure
 * @param {number} [params.totalChipsInPlay] - Raw total chips in play
 * @param {number} [params.deadStackChips=0] - Audited dead-stack / color-up burn chips
 * @returns {object}
 */
export function buildColorUpChecklist({
  blindStructure = [],
  currentLevel = 0,
  totalChipsInPlay = 0,
  deadStackChips = 0,
} = {}) {
  const structure = Array.isArray(blindStructure) ? blindStructure : [];
  const startIdx = Math.max(0, Number.isFinite(Number(currentLevel)) ? Math.floor(Number(currentLevel)) : 0);
  const rawChips = Math.max(0, Math.round(Number(totalChipsInPlay) || 0));
  const safeDead = Math.max(0, Math.round(Number(deadStackChips) || 0));
  const effectiveChipsInPlay = Math.max(0, rawChips - safeDead);

  let nextColorUpIdx = -1;
  let nextColorUpRow = null;
  let playLevelsUntil = 0;

  for (let i = startIdx; i < structure.length; i += 1) {
    const row = structure[i];
    if (!row) continue;
    const isBreak = Boolean(row.is_break || row.isBreak);
    const hasColorUp = Boolean(
      row.color_up ||
      row.colorUp ||
      /color[\s-]*up|race[\s-]*off/i.test(String(row.label || row.name || ''))
    );
    if (isBreak && hasColorUp) {
      nextColorUpIdx = i;
      nextColorUpRow = row;
      break;
    }
    if (!isBreak && i >= startIdx) {
      playLevelsUntil += 1;
    }
  }

  const retiredDenom = nextColorUpRow?.color_up || nextColorUpRow?.colorUp || null;
  const label = nextColorUpRow?.label || nextColorUpRow?.name || (nextColorUpIdx >= 0 ? 'Color-Up Break' : null);
  const isNow = nextColorUpIdx === startIdx && nextColorUpIdx >= 0;

  const items = nextColorUpRow
    ? [
        {
          id: 'cage-racks',
          label: retiredDenom
            ? `Pull Replacement Racks From Cage For ${retiredDenom} Color-Up`
            : 'Pull Replacement Chip Racks From Cage Before Break',
          priority: 'high',
        },
        {
          id: 'announce-break',
          label: isNow
            ? 'Announce Color-Up Break & Pause Table Play For Race-Off'
            : `Prepare Table Announcements (${playLevelsUntil} Level${playLevelsUntil === 1 ? '' : 's'} Remaining)`,
          priority: isNow ? 'high' : 'normal',
        },
        {
          id: 'race-off-odd-chips',
          label: 'Execute TDA High-Card Race-Off For Odd Chips On Every Active Table',
          priority: 'normal',
        },
        {
          id: 'verify-chip-total',
          label: `Reconcile Chips In Play (${effectiveChipsInPlay.toLocaleString()} Net${safeDead > 0 ? `, -${safeDead.toLocaleString()} Dead` : ''})`,
          priority: 'normal',
        },
      ]
    : [];

  return {
    has_upcoming_color_up: Boolean(nextColorUpRow),
    is_color_up_now: isNow,
    next_color_up_index: nextColorUpIdx >= 0 ? nextColorUpIdx : null,
    next_color_up_label: label,
    retired_denomination: retiredDenom,
    levels_until_color_up: nextColorUpRow ? (isNow ? 0 : playLevelsUntil) : null,
    raw_chips_in_play: rawChips,
    dead_stack_chips: safeDead,
    effective_chips_in_play: effectiveChipsInPlay,
    items,
  };
}
