/**
 * Table Utilization Report API
 * GET /api/commander/reports/table-utilization?venue_id=X&range=today|week|month|quarter|custom&start=&end=&mode=all|cash|tournament
 *
 * Returns true merged table-open hours (never 9x inflated by concurrent seats),
 * separate seat-hours & occupancy %, venue-timezone 24h & 7x24 heatmaps, and revenue/table-hour.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import {
  businessDateKey,
  businessDayRange,
  dayOfWeekOfKey,
  isDateKey,
  reportRangeStartISO,
  zonedParts,
} from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

// The most rows one source reads (r3 sweep 2026-12-11). Sessions, time
// purchases and games were one request each with .limit(5000); PostgREST
// returns at most 1,000 rows a request, so a quarter of a busy room lost
// sessions and `sessions_truncated` (>= 5,000) could never say so.
export const UTILIZATION_ROW_LIMIT = 50000;
const pagedSource = (buildQuery) => readAllPages(buildQuery, { maxRows: UTILIZATION_ROW_LIMIT })
  .then((r) => ({ data: r.rows, truncated: r.truncated, error: null }))
  .catch((error) => ({ data: null, truncated: false, error }));
import { gamesAsTableIntervals } from '../../../src/lib/commander/periodMetrics';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/table-utilization');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function roundMoney(n) {
  return Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Merge overlapping [startMs, endMs] seat intervals into true table-open duration (ms).
 */
export function mergeTimeIntervals(intervals) {
  if (!Array.isArray(intervals) || intervals.length === 0) return 0;
  const sorted = intervals
    .filter((iv) => Array.isArray(iv) && Number.isFinite(iv[0]) && Number.isFinite(iv[1]) && iv[1] > iv[0])
    .sort((a, b) => a[0] - b[0]);
  if (sorted.length === 0) return 0;

  let mergedMs = 0;
  let curStart = sorted[0][0];
  let curEnd = sorted[0][1];
  for (let i = 1; i < sorted.length; i++) {
    const [s, e] = sorted[i];
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      mergedMs += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  mergedMs += curEnd - curStart;
  return mergedMs;
}

/**
 * Session starts by clock hour (24) and by business day of week x clock hour
 * (7x24), in the venue's zone. The day of week is the venue's business day,
 * rollover hour included (r3 sweep 2026-12-11): with a 4 AM rollover a 1 AM
 * Saturday start is Friday night's play, the same day the report window and
 * Close Day put it in. It used to use calendar midnight.
 */
export function buildSessionHeatmaps(sessions, timeZone, rolloverHour = 0) {
  const hourlyHeatmap = new Array(24).fill(0);
  const weeklyHeatmap = Array.from({ length: 7 }, () => new Array(24).fill(0));
  for (const s of Array.isArray(sessions) ? sessions : []) {
    const d = new Date(s?.started_at);
    if (Number.isNaN(d.getTime())) continue;
    const parts = zonedParts(d, timeZone);
    const dateKey = businessDateKey(d, timeZone, rolloverHour);
    const dow = dateKey ? dayOfWeekOfKey(dateKey) : NaN;
    if (parts && parts.hour >= 0 && parts.hour < 24) {
      hourlyHeatmap[parts.hour]++;
      if (Number.isInteger(dow) && dow >= 0 && dow < 7) weeklyHeatmap[dow][parts.hour]++;
    }
  }
  return { hourlyHeatmap, weeklyHeatmap };
}

// Windows follow the venue's business day, rollover hour included (2026-12-11).
export function getDateRange(range, customStart, customEnd, timeZone, rolloverHour = 0, now = new Date()) {
  if (range === 'custom' && isDateKey(customStart)) {
    const s = businessDayRange(customStart, timeZone, rolloverHour);
    const e = isDateKey(customEnd) ? businessDayRange(customEnd, timeZone, rolloverHour) : null;
    return { start: s.start, end: e ? e.end : now.toISOString() };
  }
  return { start: reportRangeStartISO(range, timeZone, now, rolloverHour), end: now.toISOString() };
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    const { range = 'week', start: customStart, end: customEnd, mode = 'all' } = req.query;
    const venueId = req.query.venue_id || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Table Utilization Report')) return;

    if (range === 'custom' && (!isDateKey(customStart) || !isDateKey(customEnd) || customStart > customEnd)) {
      return res.status(400).json({ success: false, error: 'Enter A Valid Start And End Date' });
    }

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venueId);
    const { start, end } = getDateRange(range, customStart, customEnd, timeZone, rolloverHour);
    const windowStartMs = new Date(start).getTime();
    const windowEndMs = Math.min(Date.now(), new Date(end).getTime());
    const rangeDays = Math.max(1, Math.ceil((new Date(end).getTime() - windowStartMs) / (1000 * 60 * 60 * 24)));

    const [tablesRes, sessionsRes, timeRevRes, gamesRes] = await Promise.all([
      getSupabase()
        .from('commander_tables')
        .select('id, table_number, table_name, max_seats, mode, status')
        .eq('venue_id', venueId)
        .order('table_number'),
      // Real column on commander_table_sessions is started_at (not created_at)
      pagedSource(() => getSupabase()
        .from('commander_table_sessions')
        .select('id, table_number, started_at, ended_at, status')
        .eq('venue_id', venueId)
        // Every session that OVERLAPS the window: one seated before the window
        // opened and still playing inside it (an overnight seat on "Today") used
        // to be left out, so its seat hours vanished. Its time is clamped to the
        // window below; the heatmaps still count only starts inside the window.
        .lte('started_at', end)
        .or(`ended_at.is.null,ended_at.gte.${start}`)),
      pagedSource(() => getSupabase()
        .from('commander_cash_transactions')
        .select('id, amount, table_number, voided_at')
        .eq('venue_id', venueId)
        .eq('type', 'time_purchase')
        .gte('created_at', start)
        .lte('created_at', end)),
      // Untimed (desk-seated) play has no table session; the games that ran are
      // the table-open time (2026-12-08, periodMetrics.gamesAsTableIntervals).
      pagedSource(() => getSupabase()
        .from('commander_games')
        .select('id, table_id, status, started_at, created_at, closed_at')
        .eq('venue_id', venueId)
        .lte('created_at', end)
        .or(`closed_at.is.null,closed_at.gte.${start}`)),
    ]);

    if (tablesRes.error) throw tablesRes.error;
    if (sessionsRes.error) {
      console.error('[reports/table-utilization] commander_table_sessions read failed', {
        venue_id: venueId,
        code: sessionsRes.error.code,
        message: sessionsRes.error.message,
      });
      throw sessionsRes.error;
    }
    if (timeRevRes.error) throw timeRevRes.error;
    if (gamesRes.error) throw gamesRes.error;
    const gameIntervals = gamesAsTableIntervals(gamesRes.data, tablesRes.data, windowStartMs, windowEndMs);

    const allTables = tablesRes.data || [];
    const tables = mode === 'cash'
      ? allTables.filter((t) => (t.mode || 'cash') === 'cash')
      : mode === 'tournament'
        ? allTables.filter((t) => t.mode === 'tournament')
        : allTables;
    const allowedTableNums = new Set(tables.map((t) => t.table_number));

    const allSessions = (sessionsRes.data || []).filter((s) =>
      mode === 'all' || allowedTableNums.has(s.table_number)
    );

    const activeTimeTxns = (timeRevRes.data || []).filter((t) => !t.voided_at);
    const totalTimeRevenue = roundMoney(
      activeTimeTxns.reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0)
    );
    const revByTable = {};
    activeTimeTxns.forEach((t) => {
      if (t.table_number !== null && t.table_number !== undefined) {
        const k = String(t.table_number);
        revByTable[k] = roundMoney((revByTable[k] || 0) + (parseFloat(t.amount) || 0));
      }
    });

    const clampInterval = (s) => {
      if (!s?.started_at) return null;
      const rawStart = new Date(s.started_at).getTime();
      const rawEnd = s.ended_at ? new Date(s.ended_at).getTime() : windowEndMs;
      const sMs = Math.max(rawStart, windowStartMs);
      const eMs = Math.min(rawEnd, windowEndMs);
      if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) return null;
      return [sMs, eMs];
    };
    const startedInWindow = (s) => {
      const ms = s?.started_at ? new Date(s.started_at).getTime() : NaN;
      return Number.isFinite(ms) && ms >= windowStartMs && ms <= windowEndMs;
    };

    const tableStats = tables.map((table) => {
      const tSessions = allSessions.filter((s) => s.table_number === table.table_number);
      const intervals = [];
      let rawSeatMs = 0;

      const hourBuckets = new Array(24).fill(0);
      tSessions.forEach((s) => {
        const iv = clampInterval(s);
        if (iv) {
          intervals.push(iv);
          rawSeatMs += iv[1] - iv[0];
        }
        if (startedInWindow(s)) {
          const parts = zonedParts(new Date(s.started_at), timeZone);
          if (parts && parts.hour >= 0 && parts.hour < 24) {
            hourBuckets[parts.hour]++;
          }
        }
      });

      for (const g of gameIntervals) {
        if (g.table_number === table.table_number) intervals.push([new Date(g.started_at).getTime(), new Date(g.ended_at).getTime()]);
      }
      const mergedTableMs = mergeTimeIntervals(intervals);
      const tableHours = round1(mergedTableMs / 3600000);
      const seatHours = round1(rawSeatMs / 3600000);
      const sessionCount = tSessions.filter(startedInWindow).length;
      const maxSeats = Math.max(1, Number(table.max_seats) || 9);

      const hoursPerDay = round1(tableHours / rangeDays);
      const totalPossibleHours = rangeDays * 12;
      const uptimePercent = totalPossibleHours > 0
        ? Math.min(100, Math.round((tableHours / totalPossibleHours) * 100))
        : 0;

      const avgPlayers = tableHours > 0
        ? Math.min(maxSeats, round1(seatHours / tableHours))
        : 0;
      const seatOccupancyPercent = tableHours > 0
        ? Math.min(100, Math.round((seatHours / (tableHours * maxSeats)) * 100))
        : 0;

      const maxBucket = Math.max(...hourBuckets);
      const peakHour = maxBucket > 0 ? hourBuckets.indexOf(maxBucket) : null;
      const tableRevenue = revByTable[String(table.table_number)] || 0;
      const revenuePerTableHour = tableHours > 0 ? roundMoney(tableRevenue / tableHours) : 0;

      return {
        table_number: table.table_number,
        table_name: table.table_name,
        max_seats: maxSeats,
        current_mode: table.mode || 'inactive',
        current_status: table.status,
        total_hours: tableHours,
        seat_hours: seatHours,
        hours_per_day: hoursPerDay,
        session_count: sessionCount,
        avg_players: avgPlayers,
        seat_occupancy_percent: seatOccupancyPercent,
        uptime_percent: uptimePercent,
        peak_hour: peakHour,
        revenue: tableRevenue,
        revenue_per_table_hour: revenuePerTableHour,
      };
    });

    const totalTableHours = round1(tableStats.reduce((s, t) => s + t.total_hours, 0));
    const totalSeatHours = round1(tableStats.reduce((s, t) => s + t.seat_hours, 0));
    const totalSessions = tableStats.reduce((s, t) => s + t.session_count, 0);
    const activeTableStats = tableStats.filter((t) => t.session_count > 0 || t.total_hours > 0);
    const avgUptime = tableStats.length > 0
      ? Math.round(tableStats.reduce((s, t) => s + t.uptime_percent, 0) / tableStats.length)
      : 0;
    const avgSeatOccupancy = activeTableStats.length > 0
      ? Math.round(activeTableStats.reduce((s, t) => s + t.seat_occupancy_percent, 0) / activeTableStats.length)
      : 0;
    const busiestTable = tableStats.reduce(
      (best, t) => (t.total_hours > (best?.total_hours || 0) ? t : best),
      null
    );
    const overallRevenuePerTableHour = totalTableHours > 0
      ? roundMoney(totalTimeRevenue / totalTableHours)
      : 0;

    // 24h heatmap + 7x24 Day-of-Week x Hour heatmap in VENUE TIMEZONE
    const { hourlyHeatmap, weeklyHeatmap } = buildSessionHeatmaps(
      allSessions.filter(startedInWindow), timeZone, rolloverHour,
    );

    return res.status(200).json({
      success: true,
      data: {
        range: { start, end, days: rangeDays, timezone: timeZone, label: range },
        summary: {
          total_tables: tableStats.length,
          active_tables: activeTableStats.length,
          total_table_hours: totalTableHours,
          total_seat_hours: totalSeatHours,
          total_sessions: totalSessions,
          sessions_truncated: Boolean(sessionsRes.truncated || timeRevRes.truncated || gamesRes.truncated),
          avg_uptime_percent: avgUptime,
          avg_seat_occupancy_percent: avgSeatOccupancy,
          revenue_per_table_hour: overallRevenuePerTableHour,
          busiest_table: busiestTable?.table_number ?? null,
        },
        tables: tableStats,
        hourly_heatmap: hourlyHeatmap,
        weekly_heatmap: weeklyHeatmap,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/table-utilization:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
