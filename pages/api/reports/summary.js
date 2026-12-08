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
import { businessDayRange, isDateKey, reportRangeStartISO } from '../../../src/lib/commander/businessDate';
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

function getDateRange(range, timeZone, date, customStart, customEnd, rolloverHour = 0) {
  const now = new Date();
  if (range === 'custom' && isDateKey(customStart)) {
    const startRange = businessDayRange(customStart, timeZone, rolloverHour);
    const endRange = isDateKey(customEnd) ? businessDayRange(customEnd, timeZone, rolloverHour) : null;
    return {
      start: startRange.start,
      end: endRange ? endRange.end : now.toISOString(),
    };
  }
  if (range === 'today' && isDateKey(date)) {
    return businessDayRange(date, timeZone, rolloverHour);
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

    const { range = 'today', date, start: customStart, end: customEnd } = req.query;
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
