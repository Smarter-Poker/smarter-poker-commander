/**
 * Pure Multi-Table Hand-for-Hand Barrier Engine (P3-16).
 *
 * Implements TDA Hand-for-Hand synchronization:
 *  - Tracks completed table numbers within the active round (`hand_for_hand_round`)
 *  - Blocks dealing a new hand on completed tables until ALL active seated tables finish
 *  - When the final active table reports `table_hand_complete`, atomically advances
 *    `hand_for_hand_round + 1`, clears `hand_for_hand_completed_tables = []`, and
 *    burns 120 seconds (2 minutes per TDA Hand-for-Hand rule) from the tournament clock.
 */

export const TDA_HAND_FOR_HAND_BURN_SECONDS = 120;

/**
 * @param {unknown} list
 * @returns {number[]}
 */
export function normalizeTableNumbers(list) {
  if (!Array.isArray(list)) return [];
  /** @type {Set<number>} */
  const seen = new Set();
  for (const item of list) {
    const num = Number(typeof item === 'object' && item !== null ? item.table_number : item);
    if (Number.isInteger(num) && num > 0) {
      seen.add(num);
    }
  }
  return Array.from(seen).sort((a, b) => a - b);
}

/**
 * @param {{
 *   handForHandActive?: boolean,
 *   handForHandRound?: number,
 *   completedTables?: unknown[],
 *   activeTables?: unknown[]
 * }} [params]
 */
export function evaluateHandForHandState({
  handForHandActive = false,
  handForHandRound = 0,
  completedTables = [],
  activeTables = [],
} = {}) {
  const active = Boolean(handForHandActive);
  const round = active
    ? Math.max(1, Math.trunc(Number(handForHandRound) || 1))
    : Math.max(0, Math.trunc(Number(handForHandRound) || 0));
  const normActive = normalizeTableNumbers(activeTables);
  const activeSet = new Set(normActive);
  const rawCompleted = normalizeTableNumbers(completedTables);
  const normCompleted = normActive.length > 0
    ? rawCompleted.filter((t) => activeSet.has(t))
    : rawCompleted;
  const completedSet = new Set(normCompleted);
  const waitingOnTables = normActive.filter((t) => !completedSet.has(t));
  const allTablesComplete = active && normActive.length > 0 && waitingOnTables.length === 0;

  return {
    hand_for_hand_active: active,
    hand_for_hand_round: round,
    completed_tables: normCompleted,
    active_tables: normActive,
    waiting_on_tables: waitingOnTables,
    all_tables_complete: allTablesComplete,
    barrier_locked: active && waitingOnTables.length > 0 && normCompleted.length > 0,
  };
}

/**
 * @param {{
 *   clockState?: Record<string, any> | null,
 *   levelTimeRemaining?: number | null,
 *   settingsClockSeconds?: number | null,
 *   burnSeconds?: number,
 *   nowMs?: number
 * }} [params]
 */
export function burnHandForHandClockState({
  clockState = null,
  levelTimeRemaining = null,
  settingsClockSeconds = null,
  burnSeconds = TDA_HAND_FOR_HAND_BURN_SECONDS,
  nowMs = Date.now(),
} = {}) {
  const burn = Math.max(0, Math.trunc(Number(burnSeconds) || 0));
  /** @type {Record<string, any>} */
  const prevClock = clockState && typeof clockState === 'object' && !Array.isArray(clockState)
    ? { ...clockState }
    : {};

  let baseSeconds = null;
  if (Number.isFinite(Number(levelTimeRemaining)) && levelTimeRemaining !== null) {
    baseSeconds = Math.max(0, Math.trunc(Number(levelTimeRemaining)));
  } else if (Number.isFinite(Number(settingsClockSeconds)) && settingsClockSeconds !== null) {
    baseSeconds = Math.max(0, Math.trunc(Number(settingsClockSeconds)));
  } else if (Number.isFinite(Number(prevClock.remainingSeconds)) && prevClock.remainingSeconds !== null) {
    baseSeconds = Math.max(0, Math.trunc(Number(prevClock.remainingSeconds)));
  } else if (Number.isFinite(Number(prevClock.clock_seconds_remaining)) && prevClock.clock_seconds_remaining !== null) {
    baseSeconds = Math.max(0, Math.trunc(Number(prevClock.clock_seconds_remaining)));
  }

  const nextSeconds = baseSeconds !== null ? Math.max(0, baseSeconds - burn) : null;

  // Shift levelStartedAt backward by burnSeconds when clock is running from a start timestamp
  if (prevClock.levelStartedAt) {
    const parsedStart = Date.parse(String(prevClock.levelStartedAt));
    if (Number.isFinite(parsedStart)) {
      prevClock.levelStartedAt = new Date(parsedStart - burn * 1000).toISOString();
    }
  }
  if (nextSeconds !== null) {
    prevClock.remainingSeconds = nextSeconds;
    prevClock.clock_seconds_remaining = nextSeconds;
  }
  prevClock.hand_for_hand_burned_seconds =
    (Math.max(0, Math.trunc(Number(prevClock.hand_for_hand_burned_seconds) || 0))) + burn;
  prevClock.hand_for_hand_last_burn_at = new Date(nowMs).toISOString();

  return {
    nextClockState: prevClock,
    nextSecondsRemaining: nextSeconds,
    burnedSeconds: burn,
  };
}

/**
 * @param {{
 *   handForHandActive?: boolean,
 *   handForHandRound?: number,
 *   completedTables?: unknown[],
 *   activeTables?: unknown[],
 *   reportingTableNumber?: number | string,
 *   levelTimeRemaining?: number | null,
 *   settingsClockSeconds?: number | null,
 *   clockState?: Record<string, any> | null,
 *   burnSeconds?: number,
 *   nowMs?: number
 * }} [params]
 */
export function applyTableHandCompletion({
  handForHandActive = false,
  handForHandRound = 1,
  completedTables = [],
  activeTables = [],
  reportingTableNumber,
  levelTimeRemaining = null,
  settingsClockSeconds = null,
  clockState = null,
  burnSeconds = TDA_HAND_FOR_HAND_BURN_SECONDS,
  nowMs = Date.now(),
} = {}) {
  if (!handForHandActive) {
    return {
      ok: false,
      code: 'HAND_FOR_HAND_INACTIVE',
      message: 'Hand-For-Hand Mode Is Not Active For This Tournament',
    };
  }

  const tableNum = Number(reportingTableNumber);
  if (!Number.isInteger(tableNum) || tableNum <= 0) {
    return {
      ok: false,
      code: 'INVALID_TABLE_NUMBER',
      message: 'Valid Positive Integer table_number Is Required',
    };
  }

  const normActive = normalizeTableNumbers(activeTables);
  if (normActive.length > 0 && !normActive.includes(tableNum)) {
    return {
      ok: false,
      code: 'TABLE_NOT_IN_TOURNAMENT',
      message: `Table ${tableNum} Does Not Hold Active Seated Players In This Tournament`,
    };
  }

  const currentRound = Math.max(1, Math.trunc(Number(handForHandRound) || 1));
  const priorCompleted = normalizeTableNumbers(completedTables).filter(
    (t) => normActive.length === 0 || normActive.includes(t)
  );
  const alreadyReported = priorCompleted.includes(tableNum);
  const updatedCompleted = alreadyReported
    ? priorCompleted
    : normalizeTableNumbers([...priorCompleted, tableNum]);

  const effectiveActive = normActive.length > 0 ? normActive : [tableNum];
  const waitingOnTables = effectiveActive.filter((t) => !updatedCompleted.includes(t));

  if (waitingOnTables.length > 0) {
    const state = evaluateHandForHandState({
      handForHandActive: true,
      handForHandRound: currentRound,
      completedTables: updatedCompleted,
      activeTables: effectiveActive,
    });
    return {
      ok: true,
      roundAdvanced: false,
      alreadyReported,
      burnedSeconds: 0,
      nextRound: currentRound,
      nextCompletedTables: updatedCompleted,
      nextSecondsRemaining: levelTimeRemaining ?? settingsClockSeconds ?? null,
      nextClockState: clockState,
      state,
    };
  }

  // ALL active tables finished their hand for this round -> advance round & burn 120s!
  const nextRound = currentRound + 1;
  const burned = burnHandForHandClockState({
    clockState,
    levelTimeRemaining,
    settingsClockSeconds,
    burnSeconds,
    nowMs,
  });
  const state = evaluateHandForHandState({
    handForHandActive: true,
    handForHandRound: nextRound,
    completedTables: [],
    activeTables: effectiveActive,
  });

  return {
    ok: true,
    roundAdvanced: true,
    alreadyReported: false,
    completedRound: currentRound,
    unlockedTables: effectiveActive,
    burnedSeconds: burned.burnedSeconds,
    nextRound,
    nextCompletedTables: [],
    nextSecondsRemaining: burned.nextSecondsRemaining,
    nextClockState: burned.nextClockState,
    state,
  };
}
