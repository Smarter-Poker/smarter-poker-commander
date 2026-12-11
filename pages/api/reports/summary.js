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
import { businessDateKey, businessDayRange, isDateKey, reportRangeStartISO } from '../../../src/lib/commander/businessDate';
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

// The last instant of a business day, so an inclusive `.lte()` never reads the
// first row of the next day.
function lastInstant(dayRange) {
  return new Date(new Date(dayRange.end).getTime() - 1).toISOString();
}

/**
 * The report window, or null when the request does not describe one.
 *
 * Every window ends at the close of a business day, never at "now". A window
 * that ended at the request instant left out a tournament scheduled for later
 * today even though its entries were already sold, so the Reports Hub "Today"
 * disagreed with the Daily Summary for the same day. Table hours are still
 * clipped to the present inside computePeriodMetrics.
 *
 * A custom range with a missing, malformed or reversed date is refused. It
 * used to fall through to "today" and answer 200 with the wrong period.
 */
export function getDateRange(range, timeZone, date, customStart, customEnd, rolloverHour = 0, now = new Date()) {
  if (!RANGES.includes(range)) return null;
  const todayRange = businessDayRange(businessDateKey(now, timeZone, rolloverHour), timeZone, rolloverHour);
  if (!todayRange) return null;
  if (range === 'custom') {
    if (!isDateKey(customStart) || !isDateKey(customEnd) || customStart > customEnd) return null;
    const startRange = businessDayRange(customStart, timeZone, rolloverHour);
    const endRange = businessDayRange(customEnd, timeZone, rolloverHour);
    if (!startRange || !endRange) return null;
    return { start: startRange.start, end: lastInstant(endRange) };
  }
  if (range === 'today') {
    if (date !== undefined && date !== '' && date !== 'today' && !isDateKey(date)) return null;
    const dayRange = isDateKey(date) ? businessDayRange(date, timeZone, rolloverHour) : todayRange;
    return dayRange ? { start: dayRange.start, end: lastInstant(dayRange) } : null;
  }
  return { start: reportRangeStartISO(range, timeZone, now, rolloverHour), end: lastInstant(todayRange) };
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
    const currentWindow = getDateRange(range, timeZone, date, customStart, customEnd, rolloverHour);
    if (!currentWindow) {
      return res.status(400).json({ success: false, error: 'Invalid Date Range' });
    }

    const durationMs = Math.max(
      60 * 1000,
      new Date(currentWindow.end).getTime() - new Date(currentWindow.start).getTime()
    );
    const prevEnd = currentWindow.start;
    const prevStart = new Date(new Date(currentWindow.start).getTime() - durationMs).toISOString();

    const [current, prev] = await Promise.all([
      computePeriodMetrics(getSupabase(), venueId, currentWindow.start, currentWindow.end),
      computePeriodMetrics(getSupabase(), venueId, prevStart, prevEnd),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        ...current,
        prev_period: {
          total_players: prev.total_players,
          table_hours: prev.table_hours,
          tournaments_run: prev.tournaments_run,
          revenue: prev.revenue,
        },
        deltas: {
          players_pct: pctDelta(current.total_players, prev.total_players),
          table_hours_pct: pctDelta(current.table_hours, prev.table_hours),
          tournaments_pct: pctDelta(current.tournaments_run, prev.tournaments_run),
          revenue_pct: pctDelta(current.revenue, prev.revenue),
        },
        date_range: {
          start: currentWindow.start,
          end: currentWindow.end,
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
