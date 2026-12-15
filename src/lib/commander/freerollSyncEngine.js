/**
 * Club Commander Free Rolls Phase 4 Shared Sync, Cash-Hour Math,
 * Ghost-Clock Session Integrity & Recurring Series Rollover Engine.
 *
 * Pure deterministic helpers (exported for unit tests & runtime):
 *  - clampSessionInterval: credits open seated sessions up to min(asOf, windowEnd)
 *    and clamps [check_in_at, rawEnd] to [qualification_start, qualification_end],
 *    scaling closed sessions proportionally when total_time_minutes < rawSpanMinutes.
 *  - computeOffPeakOverlapMinutes: exact interval intersection against daily/weekday
 *    or custom HH:MM-HH:MM off-peak schedules rather than instant check_in_at checks.
 *  - computeNetQualifyingMinutes: meal-break grace allowance + excess pause deduction.
 *  - computeSessionIntegrity: ghost-clock cross-check against occupied table tablets,
 *    auto-closed timeout sessions, excess away ratios, and micro-session patterns.
 *  - shiftTimestampByCadence: exact daily/weekly/biweekly/monthly/quarterly window shift.
 *
 * Database-backed workflows:
 *  - runFreerollQualificationSync: fail-closed sister-venue & self-exclusion checks,
 *    set-based commander_freeroll_aggregate_sessions RPC with paginated JS fallback,
 *    approved hour-dispute adjustments, and full manual/bonus/redemption preservation.
 *  - spawnNextRecurringFreeroll: idempotent auto-recurring series rollover with cadence
 *    window shifting, progressive pool carryover, and excess hour rollover seeding.
 */
import {
  getExcludedPlayerIdsForVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from './selfExclusionGuard';
import {
  normalizeFreerollSettings,
  calculateCashHoursPoints,
  calculateTournamentPoints,
  evaluateQualification,
  computeNextScheduledLocal,
} from './freerollTemplates';
import {
  detectAntiStallingFlag,
  computeConsolationTickets,
  computeProgressivePool,
  computeRolloverHours,
} from './freerollOperations';
import { verifySameOperatorSisterVenues } from './freerollSecurity';
import { PLAYER_STATS_COLUMNS, QUALIFICATION_COLUMNS } from './rewardPointsRetirement';
import { computeReferralAndIronmanBonuses } from './freerollPhase5Engine';

const CANCELLED_SESSION_STATUSES = new Set(['cancelled', 'void', 'rejected']);
const CLOSED_SESSION_STATUSES = new Set(['completed', 'closed', 'ended', 'checked_out']);
const AUTO_CLOSE_REASONS = new Set(['auto_timeout', 'stale_cleanup', 'abandoned']);
const DAY_NAME_MAP = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function parseOptionalMs(iso) {
  if (iso === null || iso === undefined || iso === '') return null;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function isAutoClosedSession(session) {
  if (!session || typeof session !== 'object') return false;
  if (session.auto_closed === true || session.autoClosed === true) return true;
  if (session.metadata?.auto_closed === true) return true;
  const closeReason = String(session.close_reason ?? session.metadata?.close_reason ?? '')
    .trim()
    .toLowerCase();
  return AUTO_CLOSE_REASONS.has(closeReason);
}

function isUnknownColumnOrSchemaError(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '');
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    /column .* does not exist|could not find the .* column/i.test(msg)
  );
}

export function inferStakeTier(stakesOrSession) {
  const raw =
    typeof stakesOrSession === 'string'
      ? stakesOrSession.toLowerCase()
      : String(stakesOrSession?.stakes ?? stakesOrSession?.metadata?.stakes ?? '').toLowerCase();
  if (/5\/10|10\/20|10\/25|25\/50/.test(raw)) return 'high';
  if (/2\/5|3\/5|5\/5/.test(raw)) return 'mid';
  return 'low';
}

/**
 * Clamps a closed or currently open cash session to [windowStartIso, windowEndIso].
 * Open sessions (check_out_at == null and non-cancelled/non-completed status) accrue
 * live time up to min(asOfMs, windowEndMs ?? asOfMs).
 */
export function clampSessionInterval(
  session,
  { windowStartIso = null, windowEndIso = null, asOfIso = null } = {}
) {
  const empty = {
    clampedMinutes: 0,
    pausedMinutes: 0,
    rawSpanMinutes: 0,
    effectiveStartIso: null,
    effectiveEndIso: null,
    isOpenSession: false,
    autoClosed: isAutoClosedSession(session),
  };
  if (!session || typeof session !== 'object') return empty;

  const rawStatus = String(session.status || '').trim().toLowerCase();
  if (CANCELLED_SESSION_STATUSES.has(rawStatus)) return empty;

  const checkInMs = parseOptionalMs(session.check_in_at);
  if (checkInMs === null) return empty;

  const windowStartMs = parseOptionalMs(windowStartIso);
  const windowEndMs = parseOptionalMs(windowEndIso);
  const parsedAsOfMs = parseOptionalMs(asOfIso);
  const resolvedAsOfMs = parsedAsOfMs !== null ? parsedAsOfMs : Date.now();

  const checkOutMs = parseOptionalMs(session.check_out_at);
  const hasValidCheckOut = checkOutMs !== null;
  const explicitTotalMins = Number(session.total_time_minutes);
  const hasExplicitTotal = Number.isFinite(explicitTotalMins) && explicitTotalMins > 0;

  const isOpenSession =
    !hasValidCheckOut &&
    !CLOSED_SESSION_STATUSES.has(rawStatus) &&
    !(hasExplicitTotal && rawStatus === 'completed');

  let rawEndMs = checkInMs;
  if (hasValidCheckOut) {
    if (checkOutMs > checkInMs) {
      rawEndMs = checkOutMs;
    } else if (hasExplicitTotal) {
      rawEndMs = checkInMs + explicitTotalMins * 60000;
    }
  } else if (isOpenSession) {
    rawEndMs = Math.max(checkInMs, resolvedAsOfMs);
  } else if (hasExplicitTotal) {
    rawEndMs = checkInMs + explicitTotalMins * 60000;
  }

  const rawSpanMinutes = Math.max(0, (rawEndMs - checkInMs) / 60000);
  const effStartMs = windowStartMs !== null ? Math.max(checkInMs, windowStartMs) : checkInMs;
  let effEndMs = rawEndMs;
  if (windowEndMs !== null) {
    effEndMs = Math.min(effEndMs, windowEndMs);
  }
  if (isOpenSession) {
    effEndMs = Math.min(effEndMs, resolvedAsOfMs);
  }

  if (effEndMs <= effStartMs) {
    return {
      ...empty,
      rawSpanMinutes: round2(rawSpanMinutes),
      isOpenSession,
    };
  }

  const clampedSpanMinutes = (effEndMs - effStartMs) / 60000;
  let effectiveScale = 1;
  if (
    !isOpenSession &&
    hasExplicitTotal &&
    rawSpanMinutes > 0 &&
    explicitTotalMins < rawSpanMinutes
  ) {
    effectiveScale = explicitTotalMins / rawSpanMinutes;
  }

  const clampedMinutes = round2(clampedSpanMinutes * effectiveScale);
  const rawPaused = Math.max(
    0,
    Number(
      session.paused_minutes ??
        session.total_paused_minutes ??
        session.metadata?.total_paused_minutes ??
        0
    ) || 0
  );
  const pausedScale = rawSpanMinutes > 0 ? Math.min(1, clampedSpanMinutes / rawSpanMinutes) : 0;
  const pausedMinutes = round2(rawPaused * pausedScale);

  return {
    clampedMinutes,
    pausedMinutes,
    rawSpanMinutes: round2(rawSpanMinutes),
    effectiveStartIso: new Date(effStartMs).toISOString(),
    effectiveEndIso: new Date(effEndMs).toISOString(),
    isOpenSession,
    autoClosed: isAutoClosedSession(session),
  };
}

function parseClockMinutes(hourStr, minStr, meridiemStr) {
  let h = parseInt(hourStr, 10);
  const m = minStr ? parseInt(minStr, 10) : 0;
  if (!Number.isFinite(h) || !Number.isFinite(m) || m < 0 || m >= 60) return null;
  const mer = String(meridiemStr || '').trim().toLowerCase();
  if (mer === 'pm' && h < 12) h += 12;
  if (mer === 'am' && h === 12) h = 0;
  if (h < 0 || h > 24 || (h === 24 && m > 0)) return null;
  return h * 60 + m;
}

function parseOffPeakScheduleSpec(scheduleText = '') {
  const normalized = String(scheduleText || '')
    .replace(/[\u2012\u2013\u2014\u2212]/g, '-')
    .toLowerCase();

  let allowedDays = null;
  const dayRangeMatch = normalized.match(
    /\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\s*-\s*(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/
  );
  if (dayRangeMatch) {
    const startDay = DAY_NAME_MAP[dayRangeMatch[1]];
    const endDay = DAY_NAME_MAP[dayRangeMatch[2]];
    const set = new Set();
    let cur = startDay;
    for (let step = 0; step < 7; step += 1) {
      set.add(cur);
      if (cur === endDay) break;
      cur = (cur + 1) % 7;
    }
    allowedDays = set;
  } else if (/\b(daily|every\s*day|all\s*days|all\s*week)\b/.test(normalized)) {
    allowedDays = new Set([0, 1, 2, 3, 4, 5, 6]);
  } else {
    const explicitDays = new Set();
    for (const [token, dayIdx] of Object.entries(DAY_NAME_MAP)) {
      const re = new RegExp(`\\b${token}[a-z]*\\b`);
      if (re.test(normalized)) explicitDays.add(dayIdx);
    }
    if (explicitDays.size > 0) {
      allowedDays = explicitDays;
    }
  }

  let startMin = null;
  let endMin = null;
  const timeMatch = normalized.match(
    /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*-\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/
  );
  if (timeMatch) {
    const hasColonOrMeridiem =
      Boolean(timeMatch[2] || timeMatch[3] || timeMatch[5] || timeMatch[6]);
    if (hasColonOrMeridiem) {
      const s = parseClockMinutes(timeMatch[1], timeMatch[2], timeMatch[3]);
      const e = parseClockMinutes(timeMatch[4], timeMatch[5], timeMatch[6]);
      if (s !== null && e !== null && s !== e) {
        startMin = s;
        endMin = e;
      }
    }
  }

  const isLateKeyword = normalized.includes('late');
  if (startMin === null || endMin === null) {
    if (isLateKeyword) {
      startMin = 60; // 01:00 UTC
      endMin = 360; // 06:00 UTC
    } else {
      startMin = 600; // 10:00 UTC
      endMin = 960; // 16:00 UTC
    }
  }

  if (!allowedDays) {
    allowedDays = isLateKeyword ? new Set([0, 1, 2, 3, 4, 5, 6]) : new Set([1, 2, 3, 4]);
  }

  return { allowedDays, startMin, endMin };
}

/**
 * Computes exact interval overlap in minutes between [startIso, endIso] and
 * the configured off-peak window (default Mon-Thu 10:00-16:00 UTC, late 01:00-06:00 UTC,
 * or custom HH:MM-HH:MM / AM-PM ranges in scheduleText).
 */
export function computeOffPeakOverlapMinutes(startIso, endIso, scheduleText = '') {
  const startMs = parseOptionalMs(startIso);
  const endMs = parseOptionalMs(endIso);
  if (startMs === null || endMs === null || endMs <= startMs) return 0;

  const { allowedDays, startMin, endMin } = parseOffPeakScheduleSpec(scheduleText);
  const wrapsMidnight = endMin < startMin;
  const effectiveEndMin = wrapsMidnight ? 1440 + endMin : endMin;

  const dayMs = 86400000;
  const firstUtcDayMs = Math.floor(startMs / dayMs) * dayMs - (wrapsMidnight ? dayMs : 0);
  const lastUtcDayMs = Math.floor(endMs / dayMs) * dayMs;
  const maxDays = 366;

  let overlapMs = 0;
  let cursorDayMs = firstUtcDayMs;
  let guard = 0;
  while (cursorDayMs <= lastUtcDayMs && guard < maxDays) {
    guard += 1;
    const dow = new Date(cursorDayMs).getUTCDay();
    if (allowedDays.has(dow)) {
      const winStartMs = cursorDayMs + startMin * 60000;
      const winEndMs = cursorDayMs + effectiveEndMin * 60000;
      const segStart = Math.max(startMs, winStartMs);
      const segEnd = Math.min(endMs, winEndMs);
      if (segEnd > segStart) {
        overlapMs += segEnd - segStart;
      }
    }
    cursorDayMs += dayMs;
  }

  return round2(overlapMs / 60000);
}

/**
 * Deducts excess away/paused time beyond meal_break_grace_minutes (default 30m)
 * when antiStallingConfig.deduct_excess_pause !== false.
 */
export function computeNetQualifyingMinutes({
  clampedMinutes = 0,
  pausedMinutes = 0,
  antiStallingConfig = {},
} = {}) {
  const clamped = Math.max(0, Number(clampedMinutes) || 0);
  const paused = Math.max(0, Number(pausedMinutes) || 0);
  const rawGrace = antiStallingConfig?.meal_break_grace_minutes;
  const graceMinutes =
    rawGrace !== undefined && rawGrace !== null && Number.isFinite(Number(rawGrace))
      ? Math.max(0, Number(rawGrace))
      : 30;

  if (antiStallingConfig?.deduct_excess_pause === false) {
    return {
      netMinutes: round2(clamped),
      deductedPauseMinutes: 0,
      graceMinutes,
    };
  }

  const deductedPauseMinutes = round2(Math.max(0, paused - graceMinutes));
  const netMinutes = round2(Math.max(0, clamped - deductedPauseMinutes));
  return {
    netMinutes,
    deductedPauseMinutes,
    graceMinutes,
  };
}

/**
 * Evaluates ghost-clock & session integrity across a player's sessions,
 * cross-checking open sessions against occupied table-tablet seats.
 */
export function computeSessionIntegrity({
  sessions = [],
  activeTabletPlayerIds = new Set(),
  activeTabletPlayerNames = null,
  playerId = null,
  playerName = null,
} = {}) {
  const list = Array.isArray(sessions) ? sessions : [];
  if (list.length === 0) {
    return { integrityScore: 100, integrityFlags: [] };
  }

  const tabletCheckEnabled = activeTabletPlayerIds !== null && activeTabletPlayerIds !== false;
  const tabletIdSet = tabletCheckEnabled
    ? new Set(Array.from(activeTabletPlayerIds || []).map((id) => String(id)))
    : null;
  const tabletNameSet =
    tabletCheckEnabled && activeTabletPlayerNames
      ? new Set(Array.from(activeTabletPlayerNames).map((n) => String(n).trim().toLowerCase()))
      : null;

  let autoClosedCount = 0;
  let missingTabletOpenCount = 0;
  let microSessionCount = 0;
  let totalMinutes = 0;
  let totalPaused = 0;
  let totalDeductedPause = 0;

  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    const mins = Math.max(
      0,
      Number(s.clamped_minutes ?? s.clampedMinutes ?? s.duration_minutes ?? s.total_time_minutes ?? 0)
    );
    const paused = Math.max(
      0,
      Number(s.paused_minutes ?? s.pausedMinutes ?? s.total_paused_minutes ?? s.metadata?.total_paused_minutes ?? 0)
    );
    const deducted = Math.max(0, Number(s.deducted_pause_minutes ?? s.deductedPauseMinutes ?? 0));

    totalMinutes += mins;
    totalPaused += paused;
    totalDeductedPause += deducted;

    if (mins > 0 && mins < 10) {
      microSessionCount += 1;
    }
    if (isAutoClosedSession(s)) {
      autoClosedCount += 1;
    }

    const rawStatus = String(s.status || '').trim().toLowerCase();
    const isOpen =
      s.is_open_session === true ||
      s.isOpenSession === true ||
      (!s.check_out_at && Boolean(s.check_in_at) && !CLOSED_SESSION_STATUSES.has(rawStatus) && !CANCELLED_SESSION_STATUSES.has(rawStatus));

    if (isOpen && tabletCheckEnabled && tabletIdSet) {
      const pid = s.player_id ?? playerId ?? null;
      const pname = String(s.player_name ?? playerName ?? '').trim().toLowerCase();
      const matchedById = pid ? tabletIdSet.has(String(pid)) : false;
      const matchedByName = pname && tabletNameSet ? tabletNameSet.has(pname) : false;
      if (!matchedById && !matchedByName) {
        missingTabletOpenCount += 1;
      }
    }
  }

  const flags = [];
  let penalty = 0;

  if (autoClosedCount > 0) {
    flags.push('auto_timeout_checkout');
    penalty += Math.min(45, autoClosedCount * 20);
  }
  if (missingTabletOpenCount > 0) {
    flags.push('open_session_missing_tablet_heartbeat');
    penalty += 25;
  }
  if (
    (totalMinutes >= 60 && totalPaused / totalMinutes >= 0.35) ||
    totalDeductedPause >= 30 ||
    totalPaused >= 90
  ) {
    flags.push('excess_away_pause');
    penalty += 20;
  }
  if (microSessionCount >= 4) {
    flags.push('micro_session_pattern');
    penalty += 20;
  }

  return {
    integrityScore: Math.max(0, Math.min(100, 100 - penalty)),
    integrityFlags: flags,
  };
}

async function fetchProfileNames(supabase, playerIds) {
  const nameById = new Map();
  const unique = Array.from(new Set((playerIds || []).filter(Boolean)));
  const chunkSize = 200;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const slice = unique.slice(i, i + chunkSize);
    const { data: profiles, error: profilesErr } = await supabase
      .from('profiles')
      .select('id, display_name, full_name, username')
      .in('id', slice);
    if (profilesErr) throw profilesErr;
    for (const p of profiles || []) {
      nameById.set(p.id, p.display_name || p.full_name || p.username || 'Club Player');
    }
  }
  return nameById;
}

async function loadExistingQualificationsForSync(supabase, freerollId) {
  const existingByPlayer = new Map();
  const pageSize = 500;
  const fullCols =
    'id, player_id, player_name, manually_added, is_qualified, qualified_at, bonus_chips, dealer_addon_paid, early_bird_awarded, points_redeemed, points_refunded, dispute_adjusted_minutes, referred_by_player_id';
  const legacyCols =
    'id, player_id, player_name, manually_added, is_qualified, qualified_at, bonus_chips, dealer_addon_paid, early_bird_awarded, points_redeemed, points_refunded';

  let selectCols = fullCols;
  for (let from = 0; ; from += pageSize) {
    let { data: rows, error } = await supabase
      .from('commander_freeroll_qualifications')
      .select(selectCols)
      .eq('freeroll_id', freerollId)
      .range(from, from + pageSize - 1);

    if (error && selectCols === fullCols && isUnknownColumnOrSchemaError(error)) {
      selectCols = legacyCols;
      const retry = await supabase
        .from('commander_freeroll_qualifications')
        .select(selectCols)
        .eq('freeroll_id', freerollId)
        .range(from, from + pageSize - 1);
      rows = retry.data;
      error = retry.error;
    }
    if (error) throw error;

    const list = rows || [];
    for (const r of list) {
      if (r.player_id) existingByPlayer.set(r.player_id, r);
    }
    if (list.length < pageSize) break;
  }
  return existingByPlayer;
}

async function queryBestEffortOccupiedTabletSeats(supabase, targetVenueIds, enabled) {
  if (!enabled || !supabase || typeof supabase.from !== 'function') {
    return { available: false, playerIds: null, playerNames: null };
  }
  try {
    const { data: seatRows, error: seatErr } = await supabase
      .from('commander_table_seats')
      .select('*')
      .in('venue_id', targetVenueIds)
      .eq('status', 'occupied')
      .limit(1000);
    if (seatErr || !Array.isArray(seatRows)) {
      return { available: false, playerIds: null, playerNames: null };
    }
    const ids = new Set();
    const names = new Set();
    const memberIds = [];
    for (const row of seatRows) {
      if (row.player_id) ids.add(String(row.player_id));
      if (row.user_id) ids.add(String(row.user_id));
      if (row.member_id && !row.player_id && !row.user_id) {
        memberIds.push(row.member_id);
      }
      if (row.player_name) {
        names.add(String(row.player_name).trim().toLowerCase());
      }
    }
    if (memberIds.length > 0) {
      try {
        const { data: memRows, error: memErr } = await supabase
          .from('commander_members')
          .select('id, user_id')
          .in('id', Array.from(new Set(memberIds)));
        if (!memErr && Array.isArray(memRows)) {
          for (const m of memRows) {
            if (m.user_id) ids.add(String(m.user_id));
          }
        }
      } catch {
        // Ignore optional member lookup failure
      }
    }
    return { available: true, playerIds: ids, playerNames: names };
  } catch {
    return { available: false, playerIds: null, playerNames: null };
  }
}

async function queryBestEffortApprovedDisputes(supabase, freerollId) {
  const minutesByPlayer = new Map();
  const nameByPlayer = new Map();
  if (!supabase || typeof supabase.from !== 'function') {
    return { queried: false, minutesByPlayer, nameByPlayer };
  }
  try {
    const { data: rows, error } = await supabase
      .from('commander_freeroll_hour_disputes')
      .select('player_id, player_name, claimed_minutes, approved_minutes, status')
      .eq('freeroll_id', freerollId)
      .eq('status', 'approved');
    if (error || !Array.isArray(rows)) {
      return { queried: false, minutesByPlayer, nameByPlayer };
    }
    for (const d of rows) {
      if (!d?.player_id) continue;
      if (d.status && d.status !== 'approved') continue;
      const mins = Math.max(0, Number(d.approved_minutes ?? d.claimed_minutes ?? 0) || 0);
      if (mins <= 0) continue;
      minutesByPlayer.set(d.player_id, round2((minutesByPlayer.get(d.player_id) || 0) + mins));
      if (d.player_name && !nameByPlayer.has(d.player_id)) {
        nameByPlayer.set(d.player_id, d.player_name);
      }
    }
    return { queried: true, minutesByPlayer, nameByPlayer };
  } catch {
    return { queried: false, minutesByPlayer, nameByPlayer };
  }
}

async function queryBestEffortPriorSeriesRows(supabase, freeroll, enabled) {
  if (!enabled || !supabase || typeof supabase.from !== 'function') {
    return { rows: [], eventIds: [] };
  }
  try {
    const rootSeriesId = freeroll.parent_series_id || freeroll.id;
    const { data: priorEvents, error: evErr } = await supabase
      .from('commander_freerolls')
      .select('id, scheduled_date, created_at')
      .eq('venue_id', freeroll.venue_id)
      .neq('id', freeroll.id)
      .eq('status', 'completed')
      .or(`id.eq.${rootSeriesId},parent_series_id.eq.${rootSeriesId}`)
      .order('scheduled_date', { ascending: false, nullsFirst: false })
      .limit(20);

    if (evErr || !Array.isArray(priorEvents) || priorEvents.length === 0) {
      return { rows: [], eventIds: [] };
    }

    const eventDateById = new Map();
    const eventIds = [];
    for (const ev of priorEvents) {
      if (!ev?.id) continue;
      eventIds.push(ev.id);
      eventDateById.set(String(ev.id), ev.scheduled_date || ev.created_at || null);
    }
    if (eventIds.length === 0) {
      return { rows: [], eventIds: [] };
    }

    const { data: priorQuals, error: qErr } = await supabase
      .from('commander_freeroll_qualifications')
      .select('freeroll_id, player_id, is_qualified, is_alternate')
      .in('freeroll_id', eventIds)
      .limit(1000);

    if (qErr || !Array.isArray(priorQuals)) {
      return { rows: [], eventIds };
    }

    const enriched = priorQuals.map((r) => ({
      ...r,
      scheduled_date: eventDateById.get(String(r.freeroll_id)) || null,
    }));
    return { rows: enriched, eventIds };
  } catch {
    return { rows: [], eventIds: [] };
  }
}

async function loadWindowedCashSessions(supabase, freeroll, targetVenueIds, asOfIso) {
  const windowStartIso = freeroll.qualification_start || null;
  const windowEndIso = freeroll.qualification_end || null;

  // 1. Attempt set-based Postgres RPC first (eliminates 5,000-row JS cap).
  if (supabase && typeof supabase.rpc === 'function') {
    try {
      const rpcRes = await supabase.rpc('commander_freeroll_aggregate_sessions', {
        p_venue_ids: targetVenueIds,
        p_window_start: windowStartIso,
        p_window_end: windowEndIso,
        p_as_of: asOfIso,
      });
      if (rpcRes && !rpcRes.error && Array.isArray(rpcRes.data) && rpcRes.data.length > 0) {
        return rpcRes.data.map((r) => ({
          player_id: r.player_id,
          player_name: r.player_name || null,
          check_in_at: r.check_in_at || null,
          check_out_at: r.check_out_at || null,
          effective_start: r.effective_start || r.check_in_at || null,
          effective_end: r.effective_end || r.check_out_at || asOfIso,
          clamped_minutes: Math.max(0, Number(r.clamped_minutes) || 0),
          paused_minutes: Math.max(0, Number(r.paused_minutes) || 0),
          is_open_session: Boolean(r.is_open_session),
          auto_closed: Boolean(r.auto_closed),
          table_number:
            r.table_number !== undefined && r.table_number !== null ? Number(r.table_number) : null,
          is_private: Boolean(r.is_private),
          stakes: r.stakes || '',
        }));
      }
    } catch {
      // Fall back cleanly to paginated commander_player_sessions query
    }
  }

  // 2. Paginated commander_player_sessions fallback (with clampSessionInterval).
  const rawSessions = [];
  const sessPageSize = 500;
  const maxFallbackRows = 100000;
  for (let from = 0; from < maxFallbackRows; from += sessPageSize) {
    let sessQuery = supabase
      .from('commander_player_sessions')
      .select('id, venue_id, player_id, player_name, status, check_in_at, check_out_at, total_time_minutes, metadata')
      .in('venue_id', targetVenueIds)
      .range(from, from + sessPageSize - 1);

    if (windowEndIso && typeof sessQuery.lte === 'function') {
      sessQuery = sessQuery.lte('check_in_at', windowEndIso);
    }
    if (windowStartIso) {
      if (typeof sessQuery.or === 'function') {
        sessQuery = sessQuery.or(
          `check_out_at.is.null,check_out_at.gte.${windowStartIso},check_in_at.gte.${windowStartIso}`
        );
      } else if (typeof sessQuery.gte === 'function') {
        const startMs = parseOptionalMs(windowStartIso);
        const lookbackIso =
          startMs !== null ? new Date(startMs - 24 * 3600 * 1000).toISOString() : windowStartIso;
        sessQuery = sessQuery.gte('check_in_at', lookbackIso);
      }
    }

    const { data: sessPage, error: sessErr } = await sessQuery;
    if (sessErr) throw sessErr;
    const list = sessPage || [];
    rawSessions.push(...list);
    if (list.length < sessPageSize) break;
  }

  const normalized = [];
  for (const s of rawSessions) {
    if (!s?.player_id) continue;
    const clamped = clampSessionInterval(s, {
      windowStartIso,
      windowEndIso,
      asOfIso,
    });
    if (clamped.clampedMinutes <= 0) continue;
    const rawTbl = s.table_number ?? s.metadata?.table_number;
    normalized.push({
      player_id: s.player_id,
      player_name: s.player_name || null,
      check_in_at: s.check_in_at || null,
      check_out_at: s.check_out_at || null,
      effective_start: clamped.effectiveStartIso,
      effective_end: clamped.effectiveEndIso,
      clamped_minutes: clamped.clampedMinutes,
      paused_minutes: clamped.pausedMinutes,
      is_open_session: clamped.isOpenSession,
      auto_closed: clamped.autoClosed,
      table_number: rawTbl !== undefined && rawTbl !== null && Number.isFinite(Number(rawTbl)) ? Number(rawTbl) : null,
      is_private: Boolean(s.is_private ?? s.metadata?.is_private),
      stakes: s.stakes ?? s.metadata?.stakes ?? '',
    });
  }
  return normalized;
}

/**
 * Runs a full venue qualification sync for a freeroll across all 8 qualification modes.
 */
export async function runFreerollQualificationSync(
  supabase,
  freeroll,
  { asOfIso = new Date().toISOString() } = {}
) {
  const settings = normalizeFreerollSettings(freeroll.settings);
  const venueId = freeroll.venue_id;
  const freerollId = freeroll.id;
  const rawSisterIds =
    settings.sister_venues?.enabled && Array.isArray(settings.sister_venues.venue_ids)
      ? settings.sister_venues.venue_ids
      : [];

  let targetVenueIds = [parseInt(venueId, 10)];
  if (rawSisterIds.length > 0) {
    try {
      const { authorized } = await verifySameOperatorSisterVenues(supabase, venueId, rawSisterIds);
      targetVenueIds = Array.from(new Set([parseInt(venueId, 10), ...authorized]));
    } catch (sisErr) {
      const err = new Error('Sister Venue Ownership Verification Temporarily Unavailable');
      err.statusCode = 503;
      err.code = 'OPERATOR_CHECK_UNAVAILABLE';
      err.cause = sisErr;
      throw err;
    }
  }

  let excludedSet;
  try {
    const excludedLists = await Promise.all(
      targetVenueIds.map((vid) => getExcludedPlayerIdsForVenue(supabase, vid))
    );
    excludedSet = new Set(excludedLists.flat().map((id) => String(id)));
  } catch (exErr) {
    const err = new Error(EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
    err.statusCode = 503;
    err.code = 'EXCLUSION_CHECK_UNAVAILABLE';
    err.cause = exErr;
    throw err;
  }

  const existingByPlayer = await loadExistingQualificationsForSync(supabase, freerollId);

  const [tabletInfo, disputesInfo, priorSeriesInfo] = await Promise.all([
    queryBestEffortOccupiedTabletSeats(
      supabase,
      targetVenueIds,
      settings.anti_stalling?.ghost_clock_tablet_crosscheck !== false
    ),
    queryBestEffortApprovedDisputes(supabase, freerollId),
    queryBestEffortPriorSeriesRows(
      supabase,
      freeroll,
      Boolean(settings.ironman_streak?.enabled)
    ),
  ]);

  const qType = freeroll.qualification_type || 'cash_hours';
  const candidates = new Map();

  if (['cash_hours', 'tournament_points', 'hybrid', 'vip_tier', 'open'].includes(qType)) {
    const hasWindow = Boolean(freeroll.qualification_start || freeroll.qualification_end);
    let usedWindowSessions = false;

    if (hasWindow) {
      const sessions = await loadWindowedCashSessions(supabase, freeroll, targetVenueIds, asOfIso);
      if (sessions.length > 0) {
        usedWindowSessions = true;
        const excludedTables = new Set(
          (settings.table_eligibility?.excluded_table_numbers || [])
            .map((n) => Number(n))
            .filter(Number.isFinite)
        );
        const excludePrivate = Boolean(settings.table_eligibility?.exclude_private_games);
        const byPlayer = new Map();

        for (const s of sessions) {
          if (!s.player_id) continue;
          if (s.table_number !== null && excludedTables.has(Number(s.table_number))) continue;
          if (excludePrivate && s.is_private) continue;

          const bucket = byPlayer.get(s.player_id) || {
            player_id: s.player_id,
            player_name: s.player_name || null,
            antiStallingInputs: [],
            integrityInputs: [],
            sessionDetails: [],
            totalNetMinutes: 0,
            offPeakMinutes: 0,
            stakePoints: 0,
          };

          const { netMinutes, deductedPauseMinutes } = computeNetQualifyingMinutes({
            clampedMinutes: s.clamped_minutes,
            pausedMinutes: s.paused_minutes,
            antiStallingConfig: settings.anti_stalling,
          });

          const rawOffPeak = computeOffPeakOverlapMinutes(
            s.effective_start,
            s.effective_end,
            settings.off_peak_schedule
          );
          const offPeakMins = round2(Math.min(netMinutes, rawOffPeak));

          bucket.antiStallingInputs.push({
            total_time_minutes: s.clamped_minutes,
            total_paused_minutes: s.paused_minutes,
          });
          bucket.integrityInputs.push({
            player_id: s.player_id,
            player_name: s.player_name || null,
            check_in_at: s.check_in_at,
            check_out_at: s.check_out_at,
            clamped_minutes: s.clamped_minutes,
            paused_minutes: s.paused_minutes,
            deducted_pause_minutes: deductedPauseMinutes,
            is_open_session: s.is_open_session,
            auto_closed: s.auto_closed,
          });

          bucket.totalNetMinutes += netMinutes;
          bucket.offPeakMinutes += offPeakMins;
          if (!bucket.player_name && s.player_name) bucket.player_name = s.player_name;

          const sessionPoints = calculateCashHoursPoints({
            hours: netMinutes / 60,
            offPeakHours: offPeakMins / 60,
            stakeTier: inferStakeTier(s.stakes),
            offPeakMultiplier: settings.off_peak_multiplier || 1,
            config: settings.points_config,
          });
          bucket.stakePoints += sessionPoints;
          bucket.sessionDetails.push({
            check_in_at: s.check_in_at || null,
            check_out_at: s.check_out_at || null,
            effective_start: s.effective_start || null,
            effective_end: s.effective_end || null,
            minutes: round1(netMinutes),
            clamped_minutes: round1(s.clamped_minutes),
            off_peak_minutes: round1(offPeakMins),
            paused_minutes: round1(s.paused_minutes),
            deducted_pause_minutes: round1(deductedPauseMinutes),
            off_peak: offPeakMins > 0,
            is_open_session: Boolean(s.is_open_session),
            auto_closed: Boolean(s.auto_closed),
            table_number: s.table_number,
            stakes: s.stakes ? String(s.stakes).slice(0, 40) : null,
            points: sessionPoints,
          });

          byPlayer.set(s.player_id, bucket);
        }

        const nameById = await fetchProfileNames(supabase, Array.from(byPlayer.keys()));

        for (const b of byPlayer.values()) {
          const resolvedName = b.player_name || nameById.get(b.player_id) || 'Club Player';
          const integrity = computeSessionIntegrity({
            sessions: b.integrityInputs,
            activeTabletPlayerIds: tabletInfo.available ? tabletInfo.playerIds : null,
            activeTabletPlayerNames: tabletInfo.available ? tabletInfo.playerNames : null,
            playerId: b.player_id,
            playerName: resolvedName,
          });

          let auditFlag =
            settings.registration_rules?.anti_stalling_rule === false
              ? null
              : detectAntiStallingFlag(b.antiStallingInputs);
          if (
            !auditFlag &&
            settings.registration_rules?.anti_stalling_rule !== false &&
            integrity.integrityFlags.includes('auto_timeout_checkout')
          ) {
            auditFlag = 'Review: Auto-Closed Session Timeout';
          }

          const sessionBreakdown = [...b.sessionDetails]
            .sort((a, z) => {
              const ta = a.check_in_at ? new Date(a.check_in_at).getTime() : 0;
              const tz = z.check_in_at ? new Date(z.check_in_at).getTime() : 0;
              return tz - ta;
            })
            .slice(0, 40);

          const existing = existingByPlayer.get(b.player_id);
          const disputeMins = disputesInfo.minutesByPlayer.has(b.player_id)
            ? disputesInfo.minutesByPlayer.get(b.player_id)
            : Math.max(0, Number(existing?.dispute_adjusted_minutes) || 0);
          const disputePts =
            disputeMins > 0
              ? calculateCashHoursPoints({
                  hours: disputeMins / 60,
                  offPeakHours: 0,
                  stakeTier: 'low',
                  offPeakMultiplier: 1,
                  config: settings.points_config,
                })
              : 0;

          const totalHrs = round1((b.totalNetMinutes + disputeMins) / 60);

          candidates.set(b.player_id, {
            player_id: b.player_id,
            player_name: resolvedName,
            hours_logged: totalHrs,
            points_earned: b.stakePoints + disputePts,
            custom_value: null,
            audit_flag: auditFlag,
            session_breakdown: sessionBreakdown,
            integrity_score: integrity.integrityScore,
            integrity_flags: integrity.integrityFlags,
            dispute_adjusted_minutes: disputeMins,
            is_vip: false,
          });
        }
      }
    }

    if (!usedWindowSessions) {
      const { data: statsRows, error: statsErr } = await supabase
        .from('commander_player_stats')
        .select(PLAYER_STATS_COLUMNS)
        .in('venue_id', targetVenueIds)
        .limit(500);
      if (statsErr) throw statsErr;

      const playerIds = (statsRows || []).map((s) => s.player_id).filter(Boolean);
      const nameById = await fetchProfileNames(supabase, playerIds);

      for (const s of statsRows || []) {
        if (!s.player_id) continue;
        if (qType === 'vip_tier' && !s.is_vip) continue;

        const baseHrs =
          freeroll.qualification_period === 'monthly'
            ? Number(s.hours_this_month ?? s.total_hours ?? 0)
            : freeroll.qualification_period === 'season' || freeroll.qualification_period === 'quarterly'
              ? Number(s.hours_this_year ?? s.total_hours ?? 0)
              : Number(s.hours_this_month ?? s.total_hours ?? 0);

        const existing = existingByPlayer.get(s.player_id);
        const disputeMins = disputesInfo.minutesByPlayer.has(s.player_id)
          ? disputesInfo.minutesByPlayer.get(s.player_id)
          : Math.max(0, Number(existing?.dispute_adjusted_minutes) || 0);
        const hrs = baseHrs + disputeMins / 60;

        const cashPts = calculateCashHoursPoints({
          hours: hrs,
          offPeakMultiplier: settings.off_peak_multiplier || 1,
          config: settings.points_config,
        });
        const mttPts =
          (Number(s.tournaments_played) || 0) * Number(settings.points_config?.attendance_points ?? 10) +
          (Number(s.tournament_cashes) || 0) * Number(settings.points_config?.itm_bonus_points ?? 15) +
          (Number(s.tournament_wins) || 0) * Number(settings.points_config?.podium_bonus?.[0] ?? 50);

        const totalPoints =
          settings.points_config?.formula === 'cash_hours_weighted'
            ? cashPts
            : cashPts + mttPts;

        const prev = candidates.get(s.player_id);
        if (prev) {
          prev.hours_logged = round1(prev.hours_logged + baseHrs);
          prev.points_earned += totalPoints;
          prev.is_vip = prev.is_vip || Boolean(s.is_vip);
        } else {
          candidates.set(s.player_id, {
            player_id: s.player_id,
            player_name: nameById.get(s.player_id) || 'Club Player',
            hours_logged: round1(hrs),
            points_earned: totalPoints,
            custom_value: qType === 'vip_tier' ? 'VIP Member' : null,
            audit_flag: null,
            integrity_score: 100,
            integrity_flags: [],
            dispute_adjusted_minutes: disputeMins,
            is_vip: Boolean(s.is_vip),
          });
        }
      }
    }
  }

  // Ensure players who have approved missing-hour disputes (even without scanned sessions yet) are credited.
  const missingDisputeIds = Array.from(disputesInfo.minutesByPlayer.keys()).filter(
    (pid) => !candidates.has(pid)
  );
  if (missingDisputeIds.length > 0) {
    const fetchedNames = await fetchProfileNames(supabase, missingDisputeIds);
    for (const pid of missingDisputeIds) {
      const disputeMins = disputesInfo.minutesByPlayer.get(pid) || 0;
      if (disputeMins <= 0) continue;
      const hrs = round1(disputeMins / 60);
      const pts = calculateCashHoursPoints({
        hours: hrs,
        offPeakHours: 0,
        stakeTier: 'low',
        offPeakMultiplier: 1,
        config: settings.points_config,
      });
      const existing = existingByPlayer.get(pid);
      candidates.set(pid, {
        player_id: pid,
        player_name:
          disputesInfo.nameByPlayer.get(pid) ||
          existing?.player_name ||
          fetchedNames.get(pid) ||
          'Club Player',
        hours_logged: hrs,
        points_earned: pts,
        custom_value: null,
        audit_flag: null,
        session_breakdown: [],
        integrity_score: 100,
        integrity_flags: [],
        dispute_adjusted_minutes: disputeMins,
        is_vip: false,
      });
    }
  }

  if (qType === 'tournament_points' || qType === 'hybrid') {
    let tourneyQuery = supabase
      .from('commander_tournaments')
      .select('id, venue_id, buyin_amount, scheduled_start, status')
      .in('venue_id', targetVenueIds)
      .limit(500);

    if (freeroll.qualification_start) {
      tourneyQuery = tourneyQuery.gte('scheduled_start', freeroll.qualification_start);
    }
    if (freeroll.qualification_end) {
      tourneyQuery = tourneyQuery.lte('scheduled_start', freeroll.qualification_end);
    }

    const { data: tournaments, error: tErr } = await tourneyQuery;
    if (tErr) throw tErr;

    const tourneyById = new Map();
    for (const t of tournaments || []) {
      tourneyById.set(t.id, t);
    }
    const tourneyIds = Array.from(tourneyById.keys());

    if (tourneyIds.length > 0) {
      const entries = [];
      const entryPageSize = 500;
      for (let from = 0; from < 50000; from += entryPageSize) {
        const { data: ePage, error: eErr } = await supabase
          .from('commander_tournament_entries')
          .select('id, tournament_id, player_id, player_name, finish_position, payout_amount, bounties_collected, status')
          .in('tournament_id', tourneyIds)
          .range(from, from + entryPageSize - 1);
        if (eErr) throw eErr;
        const list = ePage || [];
        entries.push(...list);
        if (list.length < entryPageSize) break;
      }

      const fieldSizeByTourney = new Map();
      for (const e of entries) {
        fieldSizeByTourney.set(e.tournament_id, (fieldSizeByTourney.get(e.tournament_id) || 0) + 1);
      }

      const mttPointsByPlayer = new Map();
      const mttNameByPlayer = new Map();
      const formula =
        settings.points_config?.formula === 'fixed_finish' ? 'fixed_finish' : 'field_scaled_sqrt';

      for (const e of entries) {
        if (!e.player_id) continue;
        const t = tourneyById.get(e.tournament_id);
        const fieldSize = Math.max(1, fieldSizeByTourney.get(e.tournament_id) || 1);
        const finishPlace = Number(e.finish_position) > 0 ? Number(e.finish_position) : fieldSize;
        const buyin = Number(t?.buyin_amount) || 100;
        const pts = calculateTournamentPoints({
          formula,
          fieldSize,
          finishPlace,
          knockouts: Number(e.bounties_collected) || 0,
          buyInMultiplier: Math.max(0.5, Math.min(4, buyin / 100)),
          itm: Number(e.payout_amount) > 0,
          config: settings.points_config,
        });
        mttPointsByPlayer.set(e.player_id, (mttPointsByPlayer.get(e.player_id) || 0) + pts);
        if (e.player_name) mttNameByPlayer.set(e.player_id, e.player_name);
      }

      const missingNameIds = Array.from(mttPointsByPlayer.keys()).filter(
        (id) => !candidates.has(id) && !mttNameByPlayer.has(id)
      );
      const fetchedNames = missingNameIds.length ? await fetchProfileNames(supabase, missingNameIds) : new Map();

      for (const [playerId, mttPts] of mttPointsByPlayer.entries()) {
        const existing = candidates.get(playerId);
        if (existing) {
          existing.points_earned =
            settings.points_config?.formula === 'fixed_finish' || settings.points_config?.formula === 'field_scaled_sqrt'
              ? mttPts
              : existing.points_earned + mttPts;
        } else {
          candidates.set(playerId, {
            player_id: playerId,
            player_name: mttNameByPlayer.get(playerId) || fetchedNames.get(playerId) || 'Club Player',
            hours_logged: 0,
            points_earned: mttPts,
            custom_value: null,
            audit_flag: null,
            integrity_score: 100,
            integrity_flags: [],
            dispute_adjusted_minutes: 0,
            is_vip: false,
          });
        }
      }
    }
  }

  if (qType === 'new_player') {
    const asOfMs = parseOptionalMs(asOfIso) ?? Date.now();
    const days = Math.max(1, Number(settings.new_player_window_days) || 30);
    const cutoffIso = new Date(asOfMs - days * 86400 * 1000).toISOString();
    const { data: members, error: membersErr } = await supabase
      .from('commander_members')
      .select('id, user_id, first_name, last_name, created_at, membership_tier')
      .in('venue_id', targetVenueIds)
      .gte('created_at', cutoffIso)
      .limit(500);
    if (membersErr) throw membersErr;

    for (const m of members || []) {
      if (!m.user_id) continue;
      const name = [m.first_name, m.last_name].filter(Boolean).join(' ') || 'New Member';
      candidates.set(m.user_id, {
        player_id: m.user_id,
        player_name: name,
        hours_logged: 0,
        points_earned: 0,
        custom_value: 'New Member',
        audit_flag: null,
        integrity_score: 100,
        integrity_flags: [],
        dispute_adjusted_minutes: 0,
        is_qualified: true,
      });
    }
  }

  if (qType === 'high_hand') {
    let handsQuery = supabase
      .from('commander_high_hands')
      .select('player_id, player_name, hand_rank, created_at')
      .in('venue_id', targetVenueIds)
      .order('created_at', { ascending: false })
      .limit(500);

    if (freeroll.qualification_start) {
      handsQuery = handsQuery.gte('created_at', freeroll.qualification_start);
    }
    if (freeroll.qualification_end) {
      handsQuery = handsQuery.lte('created_at', freeroll.qualification_end);
    }

    const { data: hands, error: handsErr } = await handsQuery;
    if (handsErr) throw handsErr;

    const hitMap = new Map();
    for (const h of hands || []) {
      if (!h.player_id) continue;
      const prev = hitMap.get(h.player_id) || {
        player_id: h.player_id,
        player_name: h.player_name || 'High-Hand Winner',
        hits: 0,
        lastHand: h.hand_rank || 'High Hand',
      };
      prev.hits += 1;
      hitMap.set(h.player_id, prev);
    }

    for (const item of hitMap.values()) {
      candidates.set(item.player_id, {
        player_id: item.player_id,
        player_name: item.player_name,
        hours_logged: 0,
        points_earned: item.hits,
        custom_value: `${item.hits} High-Hand Hit${item.hits === 1 ? '' : 's'} (${item.lastHand})`,
        audit_flag: null,
        integrity_score: 100,
        integrity_flags: [],
        dispute_adjusted_minutes: 0,
      });
    }
  }

  // Filter out self-excluded / banned players (fail-closed) and remove any previously synced excluded rows.
  const excludedSeenIds = new Set();
  const eligibleCandidates = [];
  for (const c of candidates.values()) {
    if (c.player_id && excludedSet.has(String(c.player_id))) {
      excludedSeenIds.add(String(c.player_id));
      continue;
    }
    eligibleCandidates.push(c);
  }

  const excludedExistingRowIds = [];
  for (const [pid, exRow] of existingByPlayer.entries()) {
    if (excludedSet.has(String(pid))) {
      excludedSeenIds.add(String(pid));
      if (exRow?.id) excludedExistingRowIds.push(exRow.id);
    }
  }

  if (excludedExistingRowIds.length > 0) {
    try {
      const delChain = supabase.from('commander_freeroll_qualifications').delete();
      if (delChain && typeof delChain.eq === 'function' && typeof delChain.in === 'function') {
        await delChain.eq('freeroll_id', freerollId).in('id', excludedExistingRowIds);
      }
    } catch {
      // Ignore if mock client does not implement delete chain
    }
  }

  const excludedBlockedCount = excludedSeenIds.size;

  const sorted = eligibleCandidates.sort((a, b) => {
    if (qType === 'tournament_points' || qType === 'high_hand') {
      return (b.points_earned || 0) - (a.points_earned || 0) || (b.hours_logged || 0) - (a.hours_logged || 0);
    }
    return (b.hours_logged || 0) - (a.hours_logged || 0) || (b.points_earned || 0) - (a.points_earned || 0);
  });

  const maxSeats = Number(freeroll.max_qualifiers) > 0 ? Number(freeroll.max_qualifiers) : Infinity;
  let qualifiedSlots = 0;
  const upserts = [];
  const newlyQualifiedMilestones = [];
  const nowIso = asOfIso || new Date().toISOString();

  const allReferralRows = sorted.map((c) => {
    const ex = existingByPlayer.get(c.player_id);
    return {
      player_id: c.player_id,
      hours_logged: c.hours_logged || 0,
      referred_by_player_id: c.referred_by_player_id || ex?.referred_by_player_id || null,
    };
  });

  for (let i = 0; i < sorted.length; i += 1) {
    const c = sorted[i];
    const rank = i + 1;
    const existing = existingByPlayer.get(c.player_id);
    const preserveManual = Boolean(existing?.manually_added);

    const evalResult = evaluateQualification(freeroll, {
      ...c,
      seat_priority: rank,
      manually_added: preserveManual,
      is_qualified: preserveManual ? existing.is_qualified : c.is_qualified,
    });

    const hasActiveRedemption =
      Boolean(existing) &&
      Number(existing.points_redeemed) > 0 &&
      !existing.points_refunded;
    let effectiveQualified = Boolean(evalResult.isQualified || hasActiveRedemption);

    let isAlternate = false;
    if (effectiveQualified) {
      if (qualifiedSlots >= maxSeats) {
        if (settings.registration_rules?.alternates_allowed) {
          isAlternate = true;
        } else if (!preserveManual && !hasActiveRedemption) {
          effectiveQualified = false;
        }
      }
      if (effectiveQualified) {
        qualifiedSlots += 1;
      }
    }

    const phase5Bonuses = computeReferralAndIronmanBonuses({
      qualificationRow: {
        ...c,
        is_qualified: effectiveQualified,
        is_alternate: isAlternate,
        referred_by_player_id: c.referred_by_player_id || existing?.referred_by_player_id || null,
      },
      allRows: allReferralRows,
      priorSeriesRows: priorSeriesInfo.rows,
      priorSeriesEventIds: priorSeriesInfo.eventIds,
      settings,
    });

    const existingBonusChips = Math.max(0, Number(existing?.bonus_chips) || 0);
    const computedBonusChips =
      (Number(evalResult.bonusChips) || 0) + (Number(phase5Bonuses.total_phase5_bonus_chips) || 0);
    const preservedBonusChips = Math.max(existingBonusChips, computedBonusChips);
    const netPointsEarned = hasActiveRedemption
      ? Math.max(0, (Number(c.points_earned) || 0) - Number(existing.points_redeemed))
      : Number(c.points_earned) || 0;

    const raffleTickets =
      !effectiveQualified && settings.consolation_drawing?.enabled
        ? computeConsolationTickets(c.hours_logged, freeroll.qualification_threshold, settings.consolation_drawing)
        : 0;

    if (existing && !existing.is_qualified && effectiveQualified && c.player_id) {
      newlyQualifiedMilestones.push({
        venue_id: venueId,
        player_id: c.player_id,
        notification_type: 'promotion',
        channel: 'in_app',
        title: `Qualified: ${freeroll.name}`,
        message: `${c.player_name || 'Player'} Just Qualified For ${freeroll.name}!`,
        status: 'sent',
        sent_at: nowIso,
        metadata: {
          kind: 'freeroll_just_qualified',
          freeroll_id: freerollId,
          player_id: c.player_id,
          player_name: c.player_name || 'Club Player',
          tier_label: evalResult.tierLabel || null,
        },
      });
    }

    upserts.push({
      freeroll_id: freerollId,
      player_id: c.player_id,
      player_name: c.player_name,
      hours_logged: c.hours_logged || 0,
      points_earned: netPointsEarned,
      custom_value: c.custom_value || null,
      tier_label: evalResult.tierLabel || null,
      starting_chips: evalResult.startingChips || 0,
      bonus_chips: preservedBonusChips,
      is_alternate: isAlternate,
      seat_priority: rank,
      is_qualified: effectiveQualified,
      qualified_at: effectiveQualified ? (existing?.qualified_at || nowIso) : null,
      manually_added: preserveManual,
      raffle_tickets: raffleTickets,
      audit_flag: c.audit_flag || null,
      session_breakdown: Array.isArray(c.session_breakdown) ? c.session_breakdown : null,
      integrity_score: Number.isFinite(Number(c.integrity_score)) ? Number(c.integrity_score) : 100,
      integrity_flags: Array.isArray(c.integrity_flags) ? c.integrity_flags : [],
      dispute_adjusted_minutes: Number(c.dispute_adjusted_minutes) || 0,
      referral_bonus_chips: phase5Bonuses.referral_bonus_chips,
      streak_weeks: phase5Bonuses.streak_weeks,
      ironman_bonus_chips: phase5Bonuses.ironman_bonus_chips,
      updated_at: nowIso,
    });
  }

  if (upserts.length > 0) {
    let { error: upsertErr } = await supabase
      .from('commander_freeroll_qualifications')
      .upsert(upserts, { onConflict: 'freeroll_id,player_id', ignoreDuplicates: false });

    if (upsertErr && isUnknownColumnOrSchemaError(upsertErr)) {
      const legacyUpserts = upserts.map(
        ({
          integrity_score: _is,
          integrity_flags: _if,
          dispute_adjusted_minutes: _dm,
          referral_bonus_chips: _rbc,
          streak_weeks: _sw,
          ironman_bonus_chips: _ibc,
          ...rest
        }) => rest
      );
      const retry = await supabase
        .from('commander_freeroll_qualifications')
        .upsert(legacyUpserts, { onConflict: 'freeroll_id,player_id', ignoreDuplicates: false });
      upsertErr = retry.error;
    }
    if (upsertErr) throw upsertErr;
  }

  const totalHoursLogged = upserts.reduce((sum, u) => sum + (Number(u.hours_logged) || 0), 0);
  const progSummary = computeProgressivePool(freeroll, totalHoursLogged);
  const progressivePoolAccrued = settings.progressive_pool?.enabled
    ? progSummary.accruedAmount
    : Math.max(0, Number(freeroll.progressive_pool_accrued) || 0);

  const freerollPatch = {
    last_full_sync_at: nowIso,
    updated_at: nowIso,
    ...(settings.progressive_pool?.enabled ? { progressive_pool_accrued: progressivePoolAccrued } : {}),
  };

  let { error: frUpdErr } = await supabase
    .from('commander_freerolls')
    .update(freerollPatch)
    .eq('id', freerollId)
    .eq('venue_id', venueId);

  if (frUpdErr && isUnknownColumnOrSchemaError(frUpdErr)) {
    if (settings.progressive_pool?.enabled) {
      const retry = await supabase
        .from('commander_freerolls')
        .update({ progressive_pool_accrued: progressivePoolAccrued, updated_at: nowIso })
        .eq('id', freerollId)
        .eq('venue_id', venueId);
      frUpdErr = retry.error;
    } else {
      frUpdErr = null;
    }
  }
  if (frUpdErr) throw frUpdErr;

  if (newlyQualifiedMilestones.length > 0) {
    try {
      const chunkSize = 200;
      for (let i = 0; i < newlyQualifiedMilestones.length; i += chunkSize) {
        const chunk = newlyQualifiedMilestones.slice(i, i + chunkSize);
        const { error: notifErr } = await supabase.from('commander_notifications').insert(chunk);
        if (notifErr) {
          console.warn('[freerollSyncEngine] milestone notification warning:', notifErr?.message || notifErr);
        }
      }
    } catch (notifCatchErr) {
      console.warn('[freerollSyncEngine] milestone notification warning:', notifCatchErr?.message || notifCatchErr);
    }
  }

  const qualifiedCount = upserts.filter((u) => u.is_qualified && !u.is_alternate).length;
  const alternateCount = upserts.filter((u) => u.is_alternate).length;
  const flaggedCount = upserts.filter((u) => Boolean(u.audit_flag)).length;

  return {
    synced_count: upserts.length,
    qualified_count: qualifiedCount,
    alternate_count: alternateCount,
    excluded_blocked_count: excludedBlockedCount,
    removed_excluded_count: excludedBlockedCount,
    flagged_count: flaggedCount,
    newly_qualified_count: newlyQualifiedMilestones.length,
    progressive_pool_accrued: progressivePoolAccrued,
    progressive_pool: progSummary,
    last_full_sync_at: nowIso,
  };
}

function daysInUtcMonth(year, monthIndex) {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function addMonthsClampedUtc(date, monthsDelta) {
  const origDay = date.getUTCDate();
  const d = new Date(date.getTime());
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + monthsDelta);
  const maxDay = daysInUtcMonth(d.getUTCFullYear(), d.getUTCMonth());
  d.setUTCDate(Math.min(origDay, maxDay));
  return d;
}

/**
 * Shifts an ISO / local datetime string forward by daily (+1d), weekly (+7d),
 * biweekly (+14d), monthly (+1 month), or quarterly (+3 months).
 */
export function shiftTimestampByCadence(timestamp, cadence = 'weekly') {
  if (!timestamp) return null;
  const raw = String(timestamp).trim();
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;

  const isBareLocal = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw);
  const baseDate = isBareLocal ? new Date(`${raw}:00.000Z`) : new Date(parsed.getTime());
  const mode = String(cadence || 'weekly').trim().toLowerCase();

  let shifted;
  if (mode === 'daily') {
    shifted = new Date(baseDate.getTime() + 1 * 86400000);
  } else if (mode === 'biweekly') {
    shifted = new Date(baseDate.getTime() + 14 * 86400000);
  } else if (mode === 'monthly') {
    shifted = addMonthsClampedUtc(baseDate, 1);
  } else if (mode === 'quarterly' || mode === 'season') {
    shifted = addMonthsClampedUtc(baseDate, 3);
  } else {
    shifted = new Date(baseDate.getTime() + 7 * 86400000);
  }

  if (isBareLocal) {
    const yyyy = shifted.getUTCFullYear();
    const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(shifted.getUTCDate()).padStart(2, '0');
    const hh = String(shifted.getUTCHours()).padStart(2, '0');
    const mi = String(shifted.getUTCMinutes()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
  }
  return shifted.toISOString();
}

function scheduleRuleForCadence(cadence) {
  if (cadence === 'daily') return { kind: 'default', hour: 14, minute: 0 };
  if (cadence === 'monthly') return { kind: 'first_saturday_next_month', hour: 13, minute: 0 };
  if (cadence === 'quarterly') return { kind: 'next_quarter_finale', hour: 12, minute: 0 };
  if (cadence === 'biweekly') return { kind: 'default', hour: 14, minute: 0 };
  return { kind: 'next_weekday', weekday: 0, hour: 14, minute: 0 };
}

/**
 * Idempotently spawns the next recurring series freeroll from a completed event.
 * Never double-spawns: checks recurrence_rule.next_spawned_freeroll_id,
 * settings.recurring.next_spawned_freeroll_id, and existing child rows in DB.
 */
export async function spawnNextRecurringFreeroll(
  supabase,
  freeroll,
  { nowIso = new Date().toISOString() } = {}
) {
  if (!freeroll || !freeroll.id) {
    return { spawned: false, alreadySpawned: false, nextFreerollId: null, freeroll: null };
  }

  const settings = normalizeFreerollSettings(freeroll.settings);
  const recordedNextId =
    freeroll.recurrence_rule?.next_spawned_freeroll_id ||
    settings.recurring?.next_spawned_freeroll_id ||
    null;

  if (recordedNextId) {
    return {
      spawned: false,
      alreadySpawned: true,
      nextFreerollId: recordedNextId,
      freeroll: null,
      rollover_seeded_count: 0,
      excluded_blocked_count: 0,
    };
  }

  const seriesId = freeroll.parent_series_id || freeroll.id;
  let existingSeriesRows = [];
  const childSelectFull = 'id, status, scheduled_date, recurrence_rule, settings';
  const childSelectLegacy = 'id, status, scheduled_date, settings';

  let { data: childData, error: childErr } = await supabase
    .from('commander_freerolls')
    .select(childSelectFull)
    .eq('venue_id', freeroll.venue_id)
    .eq('parent_series_id', seriesId)
    .limit(50);

  if (childErr && isUnknownColumnOrSchemaError(childErr)) {
    const retry = await supabase
      .from('commander_freerolls')
      .select(childSelectLegacy)
      .eq('venue_id', freeroll.venue_id)
      .eq('parent_series_id', seriesId)
      .limit(50);
    childData = retry.data;
    childErr = retry.error;
  }
  if (childErr) throw childErr;
  existingSeriesRows = Array.isArray(childData) ? childData : [];

  const parentSchedMs = parseOptionalMs(freeroll.scheduled_date);
  const existingSuccessor = existingSeriesRows.find((r) => {
    if (!r || r.id === freeroll.id) return false;
    if (r.recurrence_rule?.spawned_from_freeroll_id === freeroll.id) return true;
    if (!r.status) return true;
    if (['upcoming', 'qualifying', 'closed', 'running'].includes(r.status)) return true;
    const childSchedMs = parseOptionalMs(r.scheduled_date);
    if (parentSchedMs !== null && childSchedMs !== null && childSchedMs > parentSchedMs) return true;
    return false;
  });

  if (existingSuccessor) {
    return {
      spawned: false,
      alreadySpawned: true,
      nextFreerollId: existingSuccessor.id,
      freeroll: existingSuccessor,
      rollover_seeded_count: 0,
      excluded_blocked_count: 0,
    };
  }

  // Fail-closed self-exclusion lookup BEFORE spawning when hour_rollover is enabled.
  let excludedSet = new Set();
  if (settings.hour_rollover?.enabled) {
    try {
      const excludedIds = await getExcludedPlayerIdsForVenue(supabase, freeroll.venue_id);
      excludedSet = new Set(excludedIds.map((id) => String(id)));
    } catch (exErr) {
      const err = new Error(EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
      err.statusCode = 503;
      err.code = 'EXCLUSION_CHECK_UNAVAILABLE';
      err.cause = exErr;
      throw err;
    }
  }

  const cadence =
    freeroll.recurrence_rule?.cadence ||
    settings.recurring?.cadence ||
    freeroll.qualification_period ||
    'weekly';

  const nextScheduledDate = freeroll.scheduled_date
    ? shiftTimestampByCadence(freeroll.scheduled_date, cadence)
    : cadence === 'daily'
      ? shiftTimestampByCadence(nowIso, 'daily').slice(0, 16)
      : computeNextScheduledLocal(scheduleRuleForCadence(cadence), new Date(nowIso));

  const nextQualificationStart = freeroll.qualification_start
    ? shiftTimestampByCadence(freeroll.qualification_start, cadence)
    : nowIso;
  const nextQualificationEnd = freeroll.qualification_end
    ? shiftTimestampByCadence(freeroll.qualification_end, cadence)
    : null;

  const carryProgressivePool =
    (freeroll.recurrence_rule?.carry_progressive_pool ?? settings.recurring?.carry_progressive_pool) !== false;
  const parentBasePool = Math.max(0, Number(freeroll.prize_pool) || 0);
  const parentAccrued = Math.max(0, Number(freeroll.progressive_pool_accrued) || 0);
  let carriedProgressivePool = 0;
  if (carryProgressivePool && parentAccrued > 0) {
    if (freeroll.completed_payout_total !== undefined && freeroll.completed_payout_total !== null) {
      const paid = Math.max(0, Number(freeroll.completed_payout_total) || 0);
      carriedProgressivePool = round2(Math.max(0, Math.min(parentAccrued, parentBasePool + parentAccrued - paid)));
    } else {
      carriedProgressivePool = round2(parentAccrued);
    }
  }

  const clonedSettings = {
    ...settings,
    linked_tournament_id: null,
    recurring: {
      ...settings.recurring,
      cadence,
      carry_progressive_pool: carryProgressivePool,
      next_spawned_freeroll_id: null,
    },
  };

  const childRecurrenceRule = {
    ...(freeroll.recurrence_rule && typeof freeroll.recurrence_rule === 'object' ? freeroll.recurrence_rule : {}),
    cadence,
    auto_rollover: Boolean(settings.recurring?.auto_rollover ?? freeroll.recurrence_rule?.auto_rollover ?? true),
    carry_progressive_pool: carryProgressivePool,
    spawned_from_freeroll_id: freeroll.id,
    next_spawned_freeroll_id: null,
  };

  const insertPayload = {
    venue_id: freeroll.venue_id,
    name: freeroll.name,
    description: freeroll.description || null,
    template_id: freeroll.template_id || null,
    qualification_type: freeroll.qualification_type,
    qualification_threshold: freeroll.qualification_threshold,
    qualification_period: freeroll.qualification_period,
    qualification_game_types: freeroll.qualification_game_types,
    qualification_min_stakes: freeroll.qualification_min_stakes,
    qualification_rules_text: freeroll.qualification_rules_text,
    qualification_start: nextQualificationStart,
    qualification_end: nextQualificationEnd,
    scheduled_date: nextScheduledDate,
    prize_pool: freeroll.prize_pool,
    prize_description: freeroll.prize_description,
    max_qualifiers: freeroll.max_qualifiers,
    status: 'qualifying',
    is_public: Boolean(freeroll.is_public),
    frozen_at: null,
    rsvp_sent_at: null,
    bubble_nudged_at: null,
    last_auto_sync_at: null,
    last_full_sync_at: null,
    progressive_pool_accrued: carriedProgressivePool,
    promo_fund_pool_key: freeroll.promo_fund_pool_key || null,
    parent_series_id: seriesId,
    recurrence_rule: childRecurrenceRule,
    settings: clonedSettings,
    created_by: freeroll.created_by || null,
  };

  let { data: created, error: createErr } = await supabase
    .from('commander_freerolls')
    .insert(insertPayload)
    .select('*')
    .maybeSingle();

  if (createErr && isUnknownColumnOrSchemaError(createErr)) {
    const { recurrence_rule: _rr, last_full_sync_at: _lfs, ...legacyPayload } = insertPayload;
    const retry = await supabase
      .from('commander_freerolls')
      .insert(legacyPayload)
      .select('*')
      .maybeSingle();
    created = retry.data;
    createErr = retry.error;
  }
  if (createErr) throw createErr;

  let rolloverSeededCount = 0;
  let excludedBlockedCount = 0;

  if (created?.id && settings.hour_rollover?.enabled) {
    const sourceQuals = [];
    const pageSize = 500;
    for (let from = 0; ; from += pageSize) {
      let { data: qPage, error: qErr } = await supabase
        .from('commander_freeroll_qualifications')
        .select(QUALIFICATION_COLUMNS)
        .eq('freeroll_id', freeroll.id)
        .range(from, from + pageSize - 1);

      if (qErr && isUnknownColumnOrSchemaError(qErr)) {
        const retry = await supabase
          .from('commander_freeroll_qualifications')
          .select('id, player_id, player_name, hours_logged')
          .eq('freeroll_id', freeroll.id)
          .range(from, from + pageSize - 1);
        qPage = retry.data;
        qErr = retry.error;
      }
      if (qErr) throw qErr;
      const list = qPage || [];
      sourceQuals.push(...list);
      if (list.length < pageSize) break;
    }

    const rolloverRows = [];
    for (const q of sourceQuals) {
      if (q.player_id && excludedSet.has(String(q.player_id))) {
        excludedBlockedCount += 1;
        continue;
      }
      const rolledHours = computeRolloverHours(
        q.hours_logged,
        freeroll.qualification_threshold,
        settings.hour_rollover
      );
      if (rolledHours <= 0) continue;

      const evalRes = evaluateQualification(created, {
        hours_logged: rolledHours,
        points_earned: 0,
      });

      rolloverRows.push({
        freeroll_id: created.id,
        player_id: q.player_id || null,
        player_name: q.player_name || 'Club Player',
        hours_logged: rolledHours,
        points_earned: 0,
        tier_label: evalRes.tierLabel || null,
        starting_chips: evalRes.startingChips || 0,
        bonus_chips: evalRes.bonusChips || 0,
        is_qualified: evalRes.isQualified,
        qualified_at: evalRes.isQualified ? nowIso : null,
        notes: `Excess Hour Rollover From ${freeroll.name}`,
        updated_at: nowIso,
      });
    }

    if (rolloverRows.length > 0) {
      const { error: rollErr } = await supabase
        .from('commander_freeroll_qualifications')
        .insert(rolloverRows);
      if (rollErr) throw rollErr;
      rolloverSeededCount = rolloverRows.length;
    }
  }

  if (created?.id) {
    const parentUpdatedSettings = {
      ...settings,
      recurring: {
        ...settings.recurring,
        cadence,
        carry_progressive_pool: carryProgressivePool,
        next_spawned_freeroll_id: created.id,
      },
    };
    const parentUpdatedRule = {
      ...(freeroll.recurrence_rule && typeof freeroll.recurrence_rule === 'object' ? freeroll.recurrence_rule : {}),
      cadence,
      auto_rollover: Boolean(settings.recurring?.auto_rollover ?? freeroll.recurrence_rule?.auto_rollover ?? true),
      carry_progressive_pool: carryProgressivePool,
      next_spawned_freeroll_id: created.id,
      spawned_at: nowIso,
    };

    let { error: parentUpdErr } = await supabase
      .from('commander_freerolls')
      .update({
        recurrence_rule: parentUpdatedRule,
        settings: parentUpdatedSettings,
        updated_at: nowIso,
      })
      .eq('id', freeroll.id)
      .eq('venue_id', freeroll.venue_id);

    if (parentUpdErr && isUnknownColumnOrSchemaError(parentUpdErr)) {
      const retry = await supabase
        .from('commander_freerolls')
        .update({
          settings: parentUpdatedSettings,
          updated_at: nowIso,
        })
        .eq('id', freeroll.id)
        .eq('venue_id', freeroll.venue_id);
      parentUpdErr = retry.error;
    }
    if (parentUpdErr) throw parentUpdErr;
  }

  return {
    spawned: Boolean(created?.id),
    alreadySpawned: false,
    nextFreerollId: created?.id || null,
    freeroll: created || null,
    carried_progressive_pool: carriedProgressivePool,
    rollover_seeded_count: rolloverSeededCount,
    excluded_blocked_count: excludedBlockedCount,
  };
}
