/**
 * Reports Summary API
 * GET /api/commander/reports/summary?range=today|week|month|quarter|custom&date=&start=&end=&venue_id=
 * Returns aggregate stats + period-over-period deltas for the Reports Hub & Daily Summary.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { businessDateKey, isDateKey } from '../../../src/lib/commander/businessDate';
import { presetPeriodKeys, previousEqualPeriod, periodInstants } from '../../../src/lib/commander/periodComparison';
import { computePeriodMetrics, pctDelta, mergeIntervalsMs } from '../../../src/lib/commander/periodMetrics';

export { mergeIntervalsMs };
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/summary');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const RANGES = ['today', 'week', 'month', 'quarter', 'custom'];

/**
 * The report period as venue business-day keys, or null when the request does
 * not describe one.
 *
 * Every period is whole business days and ends at the close of a business
 * day, never at "now". A window that ended at the request instant left out a
 * tournament scheduled for later today even though its entries were already
 * sold, so the Reports Hub "Today" disagreed with the Daily Summary for the
 * same day. Table hours are still clipped to the present inside
 * computePeriodMetrics. The presets are the last 1, 7, 30 and 90 business
 * days, today included (2026-12-11; REPORT_WINDOW_DAYS).
 *
 * A custom range with a missing, malformed or reversed date is refused. It
 * used to fall through to "today" and answer 200 with the wrong period.
 */
export function getPeriodKeys(range, timeZone, date, customStart, customEnd, rolloverHour = 0, now = new Date()) {
  if (!RANGES.includes(range)) return null;
  const todayKey = businessDateKey(now, timeZone, rolloverHour);
  if (!isDateKey(todayKey)) return null;
  if (range === 'custom') {
    if (!isDateKey(customStart) || !isDateKey(customEnd) || customStart > customEnd) return null;
    return { startKey: customStart, endKey: customEnd };
  }
  if (range === 'today') {
    if (date !== undefined && date !== '' && date !== 'today' && !isDateKey(date)) return null;
    const key = isDateKey(date) ? date : todayKey;
    return { startKey: key, endKey: key };
  }
  const preset = presetPeriodKeys(range, todayKey);
  return preset ? { startKey: preset.startKey, endKey: preset.endKey } : null;
}

/** The report window as instants: start of the first business day to the last instant of the last. */
export function getDateRange(range, timeZone, date, customStart, customEnd, rolloverHour = 0, now = new Date()) {
  const keys = getPeriodKeys(range, timeZone, date, customStart, customEnd, rolloverHour, now);
  if (!keys) return null;
  const w = periodInstants(keys.startKey, keys.endKey, timeZone, rolloverHour);
  return w ? { start: w.start, end: w.endInclusive } : null;
}

/** The previous equal period: the same number of business days immediately before. */
export function getPreviousDateRange(keys, timeZone, rolloverHour = 0) {
  const prev = keys ? previousEqualPeriod(keys.startKey, keys.endKey) : null;
  if (!prev) return null;
  const w = periodInstants(prev.startKey, prev.endKey, timeZone, rolloverHour);
  return w ? { start: w.start, end: w.endInclusive, start_key: prev.startKey, end_key: prev.endKey, days: prev.days } : null;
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

    const { date, start: customStart, end: customEnd } = req.query;
    const range = typeof req.query.range === 'string' && req.query.range ? req.query.range : 'today';
    const venueId = req.query.venue_id || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Report')) return;

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venueId);
    const keys = getPeriodKeys(range, timeZone, date, customStart, customEnd, rolloverHour);
    const currentWindow = keys ? getDateRange(range, timeZone, date, customStart, customEnd, rolloverHour) : null;
    const prevWindow = getPreviousDateRange(keys, timeZone, rolloverHour);
    if (!currentWindow || !prevWindow) {
      return res.status(400).json({ success: false, error: 'Invalid Date Range' });
    }

    const [current, prev] = await Promise.all([
      computePeriodMetrics(getSupabase(), venueId, currentWindow.start, currentWindow.end),
      computePeriodMetrics(getSupabase(), venueId, prevWindow.start, prevWindow.end),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        ...current,
        // The whole previous equal period (same number of business days just
        // before), so the Shift Packet CSV and Print compare every figure.
        prev_period: {
          total_players: prev.total_players,
          cash_players: prev.cash_players,
          tournament_entries: prev.tournament_entries,
          table_hours: prev.table_hours,
          seat_hours: prev.seat_hours,
          tournaments_run: prev.tournaments_run,
          revenue: prev.revenue,
          revenue_breakdown: prev.revenue_breakdown,
          date_range: { start: prevWindow.start, end: prevWindow.end, start_key: prevWindow.start_key, end_key: prevWindow.end_key },
        },
        period_days: prevWindow.days,
        deltas: {
          players_pct: pctDelta(current.total_players, prev.total_players),
          table_hours_pct: pctDelta(current.table_hours, prev.table_hours),
          tournaments_pct: pctDelta(current.tournaments_run, prev.tournaments_run),
          revenue_pct: pctDelta(current.revenue, prev.revenue),
        },
        date_range: {
          start: currentWindow.start,
          end: currentWindow.end,
          start_key: keys.startKey,
          end_key: keys.endKey,
          label: range,
          timezone: timeZone,
        },
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/summary:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
