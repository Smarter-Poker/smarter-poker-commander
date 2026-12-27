/**
 * Cash-Game "Third-Man-Walking" & Absent-Seat Pick-Up Timer Engine
 * Phase 3 Wave 2 - Item #24
 *
 * House pit-integrity rule:
 *  - On any cash table `(venue_id, table_number)`, count currently `'away'` seats.
 *  - When marking a new seat away, `absence_rank = currentAwayCount + 1`.
 *  - Ranks 1 and 2 (`absence_rank <= 2`): `is_third_man_walking = false`,
 *    `allowed_minutes = mealMinutes` (default 30 minutes).
 *  - Rank 3+ (`absence_rank >= 3`): `is_third_man_walking = true`,
 *    `allowed_minutes = limitMinutes` (default 12 minutes).
 *  - Any `'away'` seat past `due_at` is flagged `is_overdue = true` (`pickup_flagged = true`)
 *    for floor chip pick-up and optional tamper-evident seal-bag custody linking.
 */

export const DEFAULT_MEAL_ABSENCE_MINUTES = 30;
export const DEFAULT_THIRD_MAN_LIMIT_MINUTES = 12;
export const MIN_ABSENCE_MINUTES = 3;
export const MAX_ABSENCE_MINUTES = 180;

export function clampAbsenceMinutes(raw, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_ABSENCE_MINUTES, Math.max(MIN_ABSENCE_MINUTES, Math.round(n)));
}

/**
 * Compute Third-Man-Walking rank, allowed timer window, and due timestamp for a seat going away.
 */
export function evaluateThirdManWalkingDeparture({
  currentTableTimers = [],
  tableNumber,
  seatNumber,
  playerName = '',
  memberId = null,
  playerId = null,
  mealMinutes = DEFAULT_MEAL_ABSENCE_MINUTES,
  limitMinutes = DEFAULT_THIRD_MAN_LIMIT_MINUTES,
  nowMs = Date.now(),
} = {}) {
  const tNum = Number(tableNumber);
  const sNum = Number(seatNumber);
  if (!Number.isInteger(tNum) || tNum <= 0) {
    return { ok: false, code: 'INVALID_TABLE_NUMBER', message: 'Valid Table Number Is Required' };
  }
  if (!Number.isInteger(sNum) || sNum <= 0 || sNum > 12) {
    return { ok: false, code: 'INVALID_SEAT_NUMBER', message: 'Seat Number Must Be Between 1 And 12' };
  }

  const cleanName = String(playerName || '').trim() || `Seat ${sNum}`;
  const awayOnTable = (Array.isArray(currentTableTimers) ? currentTableTimers : []).filter(
    (row) => row && row.status === 'away' && Number(row.table_number) === tNum,
  );

  const duplicateSeat = awayOnTable.find((row) => Number(row.seat_number) === sNum);
  if (duplicateSeat) {
    return {
      ok: false,
      code: 'SEAT_ALREADY_AWAY',
      message: `Table ${tNum} Seat ${sNum} Already Has An Active Away Timer`,
      existing_timer_id: duplicateSeat.id || null,
    };
  }

  const safeMealMinutes = clampAbsenceMinutes(mealMinutes, DEFAULT_MEAL_ABSENCE_MINUTES);
  const safeLimitMinutes = clampAbsenceMinutes(limitMinutes, DEFAULT_THIRD_MAN_LIMIT_MINUTES);

  const currentAwayCount = awayOnTable.length;
  const absenceRank = currentAwayCount + 1;
  const isThirdManWalking = absenceRank >= 3;
  const allowedMinutes = isThirdManWalking ? safeLimitMinutes : safeMealMinutes;

  const baseMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const startedAt = new Date(baseMs).toISOString();
  const dueAt = new Date(baseMs + allowedMinutes * 60_000).toISOString();

  return {
    ok: true,
    record: {
      table_number: tNum,
      seat_number: sNum,
      member_id: memberId || null,
      player_id: playerId || null,
      player_name: cleanName.slice(0, 120),
      absence_rank: absenceRank,
      is_third_man_walking: isThirdManWalking,
      allowed_minutes: allowedMinutes,
      started_at: startedAt,
      due_at: dueAt,
      status: 'away',
    },
  };
}

/**
 * Annotate table absent-timer rows with live countdowns and floor chip pick-up flags.
 */
export function annotateAbsentTimers(timers = [], { nowMs = Date.now() } = {}) {
  const evalNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const list = (Array.isArray(timers) ? timers : []).filter((t) => t && typeof t === 'object');

  let awayCount = 0;
  let overdueCount = 0;
  let thirdManActiveCount = 0;

  const annotated = list.map((timer) => {
    const dueMs = Date.parse(String(timer.due_at || ''));
    const isAway = timer.status === 'away';
    const deltaMs = Number.isFinite(dueMs) ? (dueMs - evalNow) : 0;
    const isOverdue = isAway && Number.isFinite(dueMs) && deltaMs <= 0;
    const remainingSeconds = isAway && deltaMs > 0 ? Math.ceil(deltaMs / 1000) : 0;
    const overdueSeconds = isOverdue ? Math.floor(Math.abs(deltaMs) / 1000) : 0;

    if (isAway) {
      awayCount += 1;
      if (timer.is_third_man_walking) thirdManActiveCount += 1;
      if (isOverdue) overdueCount += 1;
    }

    return {
      ...timer,
      remaining_seconds: remainingSeconds,
      overdue_seconds: overdueSeconds,
      is_overdue: isOverdue,
      pickup_flagged: isOverdue,
    };
  });

  return {
    summary: {
      total_count: annotated.length,
      away_count: awayCount,
      overdue_count: overdueCount,
      third_man_active_count: thirdManActiveCount,
    },
    timers: annotated,
  };
}
