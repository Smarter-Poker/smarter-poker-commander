/**
 * End-of-shift floor report (2026-12-11, Wave 2 Dealer Breakdown & Trends).
 * GET /api/commander/reports/floor-shift?venue_id=...&date=YYYY-MM-DD
 *     [&start_time=HH:MM&end_time=HH:MM][&push_interval_minutes=30]
 *
 * For one venue business day (default: the current one), or one shift of it
 * given as venue wall-clock times:
 *  - floor calls: counts by status and reason; median and 90th percentile
 *    time to claim and time to resolve;
 *  - dealer pushes on time vs late: gaps between dealer starts on the same
 *    table against the push interval (15 to 60) plus 5 minutes' grace;
 *  - must-move fill times: from the time session that ended on the receiving
 *    table to the must_move_transfer that filled the seat;
 *  - table occupancy by hour: tables with a game open, and average seated
 *    players from time sessions;
 *  - dealer_breakdown: per-dealer downs dealt, total minutes, average down
 *    minutes, late pushes, and break count in the window;
 *  - trend_comparison: current shift compared against the trailing 4
 *    same-weekday shifts (returning null honestly whenever prior shifts have
 *    zero data).
 *
 * Auth: managers (it sits with the other reports), own venue only.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { addDaysToKey, formatDateKey } from '../../../src/lib/commander/businessDate';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { DEFAULT_PUSH_INTERVAL_MINUTES } from '../../../src/lib/commander/dealerRotation';
import {
  dealerPushStats, floorCallStats, mustMoveFillStats, occupancyByHour, resolveReportWindow,
  MUST_MOVE_FILL_WINDOW_MINUTES, PUSH_GRACE_MINUTES,
} from '../../../src/lib/commander/floorRecords';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/floor-shift');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const LOOKBACK_MS = 24 * 60 * 60 * 1000;
const TREND_WEEKS = 4;

const toMs = (value) => {
  if (value === null || value === undefined || value === '') return NaN;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : NaN;
};

const round1 = (n) => (n === null || n === undefined || !Number.isFinite(Number(n))
  ? null
  : Math.round(Number(n) * 10) / 10);

const mean = (values) => {
  const nums = (Array.isArray(values) ? values : []).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number);
  if (nums.length === 0) return null;
  return nums.reduce((sum, v) => sum + v, 0) / nums.length;
};

export function clampPushInterval(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_PUSH_INTERVAL_MINUTES;
  return Math.max(15, Math.min(60, Math.round(n)));
}

// Each source is read 1,000 rows a page until done (r3 sweep 2026-12-11).
async function read(label, unavailable, factory) {
  try {
    const { data, error } = await readAllPages(factory)
      .then((r) => ({ data: r.rows, error: null }), (e) => ({ data: null, error: e }));
    if (error) {
      console.error('[reports/floor-shift] read failed', { source: label, message: error.message });
      if (unavailable && !unavailable.includes(label)) unavailable.push(label);
      return [];
    }
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('[reports/floor-shift] read threw', { source: label, message: err?.message });
    if (unavailable && !unavailable.includes(label)) unavailable.push(label);
    return [];
  }
}

const overlaps = (row, startCol, endCol, start, end) => {
  const s = new Date(row?.[startCol[0]] || row?.[startCol[1]] || 0).getTime();
  const e = row?.[endCol] ? new Date(row[endCol]).getTime() : Infinity;
  return s < new Date(end).getTime() && e > new Date(start).getTime();
};

function dealerKeyOf(row) {
  if (row?.dealer_id) return `id:${String(row.dealer_id)}`;
  const cleanName = String(row?.dealer_name || 'Dealer').trim().toLowerCase();
  return `name:${cleanName || 'dealer'}`;
}

/**
 * Per-dealer breakdown across the shift window [start, end):
 * downs_dealt, total_minutes, avg_down_minutes, late_pushes, break_count.
 * Pure so unit tests verify the math directly without a live DB.
 */
export function computeDealerBreakdown({
  rotations = [],
  start,
  end,
  intervalMinutes = DEFAULT_PUSH_INTERVAL_MINUTES,
  graceMinutes = PUSH_GRACE_MINUTES,
  nowMs = Date.now(),
}) {
  const startMs = toMs(start);
  const endMs = toMs(end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];

  const capMs = Math.min(endMs, Number.isFinite(nowMs) ? nowMs : endMs);
  const limitMin = Number(intervalMinutes) + Number(graceMinutes);

  // Identify late pushes on the same table (exact parity with dealerPushStats)
  const lateRotationIds = new Set();
  const lateFallbackKeys = new Map();
  const byTable = new Map();
  for (const r of Array.isArray(rotations) ? rotations : []) {
    const at = toMs(r?.started_at);
    if (!Number.isFinite(at)) continue;
    const tKey = r.table_number !== null && r.table_number !== undefined
      ? `n:${r.table_number}`
      : (r.table_id ? `id:${r.table_id}` : null);
    if (!tKey) continue;
    if (!byTable.has(tKey)) byTable.set(tKey, []);
    byTable.get(tKey).push({ ...r, at });
  }
  for (const list of byTable.values()) {
    list.sort((a, b) => a.at - b.at);
    for (let i = 1; i < list.length; i += 1) {
      if (list[i].at < startMs || list[i].at >= endMs) continue;
      const gapMin = (list[i].at - list[i - 1].at) / 60000;
      if (gapMin > limitMin) {
        if (list[i].id) lateRotationIds.add(String(list[i].id));
        else {
          const dk = dealerKeyOf(list[i]);
          lateFallbackKeys.set(dk, (lateFallbackKeys.get(dk) || 0) + 1);
        }
      }
    }
  }

  const byDealer = new Map();
  for (const r of Array.isArray(rotations) ? rotations : []) {
    const s = toMs(r?.started_at);
    if (!Number.isFinite(s) || s >= endMs) continue;
    const rawEnd = toMs(r?.ended_at);
    const hasEnd = Number.isFinite(rawEnd);
    const explicitDur = Number(r?.duration_minutes);
    const effectiveEnd = hasEnd
      ? rawEnd
      : (Number.isFinite(explicitDur) && explicitDur > 0 ? s + explicitDur * 60000 : capMs);

    if (effectiveEnd <= startMs) continue;

    const dk = dealerKeyOf(r);
    if (!byDealer.has(dk)) {
      byDealer.set(dk, {
        dealer_id: r.dealer_id || null,
        dealer_name: String(r.dealer_name || 'Dealer').trim() || 'Dealer',
        downs_dealt: 0,
        total_minutes_raw: 0,
        late_pushes: lateFallbackKeys.get(dk) || 0,
        break_count: 0,
      });
    }
    const entry = byDealer.get(dk);
    if (!entry.dealer_id && r.dealer_id) entry.dealer_id = r.dealer_id;

    const overlapMinutes = Math.max(0, Math.min(effectiveEnd, endMs) - Math.max(s, startMs)) / 60000;
    entry.downs_dealt += 1;
    entry.total_minutes_raw += overlapMinutes;
    if (r.id && lateRotationIds.has(String(r.id))) {
      entry.late_pushes += 1;
    }
    if (r.break_after === true) {
      entry.break_count += 1;
    }
  }

  return Array.from(byDealer.values())
    .map((entry) => ({
      dealer_id: entry.dealer_id,
      dealer_name: entry.dealer_name,
      downs_dealt: entry.downs_dealt,
      total_minutes: round1(entry.total_minutes_raw) ?? 0,
      avg_down_minutes: entry.downs_dealt > 0 ? round1(entry.total_minutes_raw / entry.downs_dealt) : null,
      late_pushes: entry.late_pushes,
      break_count: entry.break_count,
    }))
    .sort((a, b) => (b.downs_dealt - a.downs_dealt)
      || (b.total_minutes - a.total_minutes)
      || a.dealer_name.localeCompare(b.dealer_name));
}

/**
 * Computes the 5 comparable shift KPIs for a single shift window.
 * Returns null for any metric with zero observations (never fabricates values).
 */
export function computeShiftTrendMetrics({
  calls = [],
  rotations = [],
  transfers = [],
  fillSessions = [],
  liveGames = [],
  liveSessions = [],
  start,
  end,
  timeZone,
  intervalMinutes = DEFAULT_PUSH_INTERVAL_MINUTES,
  nowMs = Date.now(),
}) {
  const claimSecs = [];
  const resolveSecs = [];
  for (const c of Array.isArray(calls) ? calls : []) {
    const created = toMs(c?.created_at);
    const claimed = toMs(c?.responded_at);
    if (Number.isFinite(created) && Number.isFinite(claimed) && claimed >= created) {
      claimSecs.push((claimed - created) / 1000);
    }
    const resolved = toMs(c?.resolved_at);
    if (Number.isFinite(created) && Number.isFinite(resolved) && resolved >= created) {
      resolveSecs.push((resolved - created) / 1000);
    }
  }

  const pushStats = dealerPushStats(rotations, intervalMinutes, PUSH_GRACE_MINUTES, { windowStart: start });
  const moveStats = mustMoveFillStats(transfers, fillSessions);
  const measuredMoveFills = (moveStats.rows || [])
    .map((r) => r.fill_sec)
    .filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)));

  let peakOccupiedSeats = null;
  if (liveSessions.length > 0 || liveGames.length > 0) {
    const occ = occupancyByHour({ start, end, games: liveGames, sessions: liveSessions, timeZone, now: nowMs });
    const seatedVals = occ.map((o) => o.seated_avg).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)));
    if (seatedVals.length > 0) {
      peakOccupiedSeats = round1(Math.max(...seatedVals));
    }
  }

  const hasAnyData = (Array.isArray(calls) && calls.length > 0)
    || pushStats.total > 0
    || measuredMoveFills.length > 0
    || liveSessions.length > 0
    || liveGames.length > 0;

  return {
    has_data: hasAnyData,
    call_claim_avg_sec: round1(mean(claimSecs)),
    call_resolve_avg_sec: round1(mean(resolveSecs)),
    on_time_push_pct: pushStats.on_time_pct,
    must_move_avg_sec: round1(mean(measuredMoveFills)),
    peak_occupied_seats: peakOccupiedSeats,
  };
}

/**
 * Compares the selected shift's KPIs against the trailing 4 same-weekday shifts.
 * Any metric with zero prior observations returns baseline_avg: null, delta: null.
 */
export function buildTrendComparison({ weekday, currentMetrics, priorShiftMetrics = [], priorDates = [], trendUnavailable = [] }) {
  const metricKeys = [
    'call_claim_avg_sec',
    'call_resolve_avg_sec',
    'on_time_push_pct',
    'must_move_avg_sec',
    'peak_occupied_seats',
  ];
  const metrics = {};
  for (const key of metricKeys) {
    const current = currentMetrics?.[key] ?? null;
    const priorVals = priorShiftMetrics
      .map((s) => s?.[key])
      .filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)))
      .map(Number);
    const baselineAvg = priorVals.length > 0 ? round1(mean(priorVals)) : null;
    const delta = current !== null && baselineAvg !== null ? round1(current - baselineAvg) : null;
    metrics[key] = {
      current,
      baseline_avg: baselineAvg,
      delta,
      sample_shifts: priorVals.length,
    };
  }
  const cleanDay = weekday || 'Day';
  return {
    weekday: cleanDay,
    comparison_label: `4-${cleanDay} Average`,
    prior_dates: priorDates,
    prior_shifts_with_data: priorShiftMetrics.filter((s) => s?.has_data).length,
    unavailable: trendUnavailable,
    metrics,
  };
}

async function fetchWindowSources(sb, venueId, span, unavailable) {
  const { start, end } = span;
  const lookback = new Date(new Date(start).getTime() - LOOKBACK_MS).toISOString();
  const fillLookback = new Date(new Date(start).getTime() - MUST_MOVE_FILL_WINDOW_MINUTES * 60000).toISOString();

  const [calls, rotations, transfers, sessions, games] = await Promise.all([
    read('Floor Calls', unavailable, () => sb.from('commander_floor_calls')
      .select('id, table_number, reason, priority, status, created_at, responded_at, resolved_at, responded_by')
      .eq('venue_id', venueId).gte('created_at', start).lt('created_at', end)),
    read('Dealer Rotations', unavailable, () => sb.from('commander_dealer_rotations')
      .select('id, dealer_id, dealer_name, table_id, table_number, started_at, ended_at, duration_minutes, break_after')
      .eq('venue_id', venueId).gte('started_at', lookback).lt('started_at', end)),
    read('Must-Move Transfers', unavailable, () => sb.from('commander_activity_log')
      .select('id, metadata, created_at')
      .eq('venue_id', venueId).eq('event_type', 'must_move_transfer')
      .gte('created_at', start).lt('created_at', end)),
    read('Time Sessions', unavailable, () => sb.from('commander_table_sessions')
      .select('id, table_number, started_at, ended_at')
      .eq('venue_id', venueId).gte('started_at', lookback).lt('started_at', end)),
    read('Games', unavailable, () => sb.from('commander_games')
      .select('id, table_id, created_at, started_at, closed_at')
      .eq('venue_id', venueId).gte('created_at', lookback).lt('created_at', end)),
  ]);

  const liveSessions = sessions.filter((s) => overlaps(s, ['started_at', 'created_at'], 'ended_at', start, end));
  const liveGames = games.filter((g) => overlaps(g, ['started_at', 'created_at'], 'closed_at', start, end));
  const fillFrom = new Date(fillLookback).getTime();
  const endMs = new Date(end).getTime();
  const fillSessions = sessions.filter((s) => {
    const ended = s.ended_at ? new Date(s.ended_at).getTime() : NaN;
    return Number.isFinite(ended) && ended >= fillFrom && ended < endMs;
  });

  return { calls, rotations, transfers, sessions, games, liveSessions, liveGames, fillSessions };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    const staff = await guardManager(req, res);
    if (!staff) return;
    const venueId = req.query?.venue_id || staff.venue_id;
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Floor Report')) return;

    const sb = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const span = resolveReportWindow({
      date: req.query?.date, startTime: req.query?.start_time, endTime: req.query?.end_time, timeZone, rolloverHour,
    });
    if (!span) return res.status(400).json({ success: false, error: 'Choose A Shift Inside The Business Day' });
    const { start, end } = span;
    const interval = clampPushInterval(req.query?.push_interval_minutes);
    const unavailable = [];
    const nowMs = Date.now();

    // Build the 4 trailing same-weekday shift windows
    const priorDates = [];
    const priorSpans = [];
    for (let w = 1; w <= TREND_WEEKS; w += 1) {
      const priorKey = addDaysToKey(span.key, -7 * w);
      if (!priorKey) continue;
      const pSpan = resolveReportWindow({
        date: priorKey,
        startTime: req.query?.start_time,
        endTime: req.query?.end_time,
        timeZone,
        rolloverHour,
      });
      if (pSpan) {
        priorDates.push(priorKey);
        priorSpans.push(pSpan);
      }
    }

    const trendUnavailable = [];
    const [currentData, ...priorDataList] = await Promise.all([
      fetchWindowSources(sb, venueId, span, unavailable),
      ...priorSpans.map((pSpan) => fetchWindowSources(sb, venueId, pSpan, trendUnavailable)),
    ]);

    const { calls, rotations, transfers, liveSessions, liveGames, fillSessions } = currentData;
    const currentTrendMetrics = computeShiftTrendMetrics({
      calls,
      rotations,
      transfers,
      fillSessions,
      liveGames,
      liveSessions,
      start,
      end,
      timeZone,
      intervalMinutes: interval,
      nowMs,
    });

    const priorShiftMetrics = priorDataList.map((pData, idx) => computeShiftTrendMetrics({
      calls: pData.calls,
      rotations: pData.rotations,
      transfers: pData.transfers,
      fillSessions: pData.fillSessions,
      liveGames: pData.liveGames,
      liveSessions: pData.liveSessions,
      start: priorSpans[idx].start,
      end: priorSpans[idx].end,
      timeZone,
      intervalMinutes: interval,
      nowMs,
    }));

    const weekday = formatDateKey(span.key, { weekday: 'long' }) || 'Day';
    const dealerBreakdown = computeDealerBreakdown({
      rotations,
      start,
      end,
      intervalMinutes: interval,
      graceMinutes: PUSH_GRACE_MINUTES,
      nowMs,
    });
    const trendComparison = buildTrendComparison({
      weekday,
      currentMetrics: currentTrendMetrics,
      priorShiftMetrics,
      priorDates,
      trendUnavailable,
    });

    return res.status(200).json({
      success: true,
      data: {
        business_date: span.key,
        shift: span.shift,
        start, end, time_zone: timeZone,
        floor_calls: floorCallStats(calls),
        dealer_pushes: dealerPushStats(rotations, interval, PUSH_GRACE_MINUTES, { windowStart: start }),
        must_move: mustMoveFillStats(transfers, fillSessions),
        occupancy: occupancyByHour({ start, end, games: liveGames, sessions: liveSessions, timeZone }),
        dealer_breakdown: dealerBreakdown,
        trend_comparison: trendComparison,
        unavailable,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[reports/floor-shift] error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Could Not Load The Floor Report' });
  }
}
