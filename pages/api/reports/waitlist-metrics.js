import { readWaitlistPages } from '../../../src/lib/commander/readWaitlistPages';
/**
 * Waitlist Metrics Report API
 * GET /api/commander/reports/waitlist-metrics?venue_id=X&range=today|week|month|quarter|custom&start=&end=
 *
 * Returns: avg/median/max wait time, call-to-seat response time, resolved conversion rate,
 * abandonment & no-show rate, pass rate, signup source mix, game breakdown, and 24h venue-TZ demand.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import {
  businessDayRange,
  isDateKey,
  reportRangeStartISO,
  zonedParts,
} from '../../../src/lib/commander/businessDate';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/waitlist-metrics');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function getDateRange(range, customStart, customEnd, timeZone) {
  const now = new Date();
  if (range === 'custom' && isDateKey(customStart)) {
    const s = businessDayRange(customStart, timeZone);
    const e = isDateKey(customEnd) ? businessDayRange(customEnd, timeZone) : null;
    return { start: s.start, end: e ? e.end : now.toISOString() };
  }
  return { start: reportRangeStartISO(range, timeZone, now), end: now.toISOString() };
}

function safeMax(arr) {
  return arr.reduce((m, v) => (v > m ? v : m), 0);
}

function normalizeSource(method) {
  const raw = String(method || '').trim().toLowerCase();
  if (!raw) return 'desk';
  if (raw.includes('app') || raw.includes('online') || raw.includes('mobile') || raw.includes('web')) return 'app';
  if (raw.includes('kiosk') || raw.includes('qr')) return 'kiosk';
  if (raw.includes('phone') || raw.includes('call') || raw.includes('sms')) return 'phone';
  if (raw.includes('desk') || raw.includes('walk') || raw.includes('staff') || raw.includes('floor')) return 'desk';
  return raw;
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

    const { range = 'week', start: customStart, end: customEnd } = req.query;
    const venueId = req.query.venue_id || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Waitlist Metrics')) return;

    if (range === 'custom' && (!isDateKey(customStart) || !isDateKey(customEnd) || customStart > customEnd)) {
      return res.status(400).json({ success: false, error: 'Enter A Valid Start And End Date' });
    }

    const timeZone = await fetchVenueTimeZone(getSupabase(), venueId);
    const { start, end } = getDateRange(range, customStart, customEnd, timeZone);

    const withinRange = (table, columns) => readWaitlistPages(() => getSupabase()
      .from(table)
      .select(columns)
      .eq('venue_id', venueId)
      .gte('created_at', start)
      .lt('created_at', end), 500);
    const [entriesRes, historyRes] = await Promise.all([
      withinRange('commander_waitlist', 'id, game_type, stakes, status, created_at, last_called_at, seated_at, player_phone, signup_method, pass_count'),
      withinRange('commander_waitlist_history', 'id, was_seated'),
    ]);

    if (entriesRes.error) {
      console.error('[reports/waitlist-metrics] commander_waitlist read failed', {
        venue_id: venueId,
        code: entriesRes.error.code,
        message: entriesRes.error.message,
      });
      throw entriesRes.error;
    }
    if (historyRes.error) throw historyRes.error;

    const all = entriesRes.data || [];
    // History rows include entries that were deleted from commander_waitlist when removed/abandoned
    const historyRows = Array.isArray(historyRes.data) ? historyRes.data : [];
    const removedHistory = historyRows.filter((h) => h.was_seated === false);

    const seated = all.filter((e) => e.status === 'seated');
    const called = all.filter((e) => e.status === 'called');
    const noShows = all.filter((e) => e.status === 'no_show' || e.status === 'passed');
    const removedLive = all.filter((e) => e.status === 'removed' || e.status === 'cancelled');
    const waiting = all.filter((e) => e.status === 'waiting');

    // Only count history walk-aways beyond what is already captured as removed/cancelled/no_show in live rows
    const liveRemovedCount = removedLive.length;
    const extraAbandonedFromHistory = Math.max(0, removedHistory.length - liveRemovedCount);
    const totalRemoved = liveRemovedCount + extraAbandonedFromHistory;
    const total = all.length + extraAbandonedFromHistory;

    // Wait times: created_at -> seated_at || last_called_at
    const waitTimes = [];
    all.forEach((e) => {
      const target = e.seated_at || e.last_called_at;
      if (target && e.created_at) {
        const mins = (new Date(target).getTime() - new Date(e.created_at).getTime()) / 60000;
        if (Number.isFinite(mins) && mins >= 0) waitTimes.push(mins);
      }
    });
    const sortedWaits = [...waitTimes].sort((a, b) => a - b);
    const avgWaitMinutes = sortedWaits.length > 0
      ? Math.round(sortedWaits.reduce((a, b) => a + b, 0) / sortedWaits.length)
      : 0;
    const medianIndex = (sortedWaits.length - 1) / 2;
    const medianWait = sortedWaits.length > 0
      ? Math.round((sortedWaits[Math.floor(medianIndex)] + sortedWaits[Math.ceil(medianIndex)]) / 2)
      : 0;
    const maxWait = sortedWaits.length > 0 ? Math.round(safeMax(sortedWaits)) : 0;

    // Call-to-seat response time: last_called_at -> seated_at
    const responseTimes = [];
    seated.forEach((e) => {
      if (e.last_called_at && e.seated_at) {
        const mins = (new Date(e.seated_at).getTime() - new Date(e.last_called_at).getTime()) / 60000;
        if (Number.isFinite(mins) && mins >= 0) responseTimes.push(mins);
      }
    });
    const avgResponseMinutes = responseTimes.length > 0
      ? Math.round((responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length) * 10) / 10
      : 0;

    // Funnel rates exclude still-waiting & currently-called from resolved denominator
    const resolvedCount = seated.length + noShows.length + totalRemoved;
    const callToSeatRate = resolvedCount > 0 ? Math.round((seated.length / resolvedCount) * 100) : 0;
    const noShowRate = resolvedCount > 0 ? Math.round((noShows.length / resolvedCount) * 100) : 0;
    const abandonmentRate = resolvedCount > 0
      ? Math.round(((noShows.length + totalRemoved) / resolvedCount) * 100)
      : 0;

    // Pass rate
    const passedEntries = all.filter((e) => (Number(e.pass_count) || 0) > 0 || e.status === 'passed');
    const totalPasses = all.reduce((sum, e) => sum + (Number(e.pass_count) || 0), 0);
    const passRate = all.length > 0 ? Math.round((passedEntries.length / all.length) * 100) : 0;

    // Signup source mix
    const sourceCounts = {};
    all.forEach((e) => {
      const src = normalizeSource(e.signup_method);
      sourceCounts[src] = (sourceCounts[src] || 0) + 1;
    });
    const signupSources = Object.entries(sourceCounts)
      .map(([source, count]) => ({
        source,
        count,
        percent: all.length > 0 ? Math.round((count / all.length) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    // Game type breakdown
    const byGame = {};
    all.forEach((e) => {
      const key = `${e.game_type || 'Unknown'} ${e.stakes || ''}`.trim();
      if (!byGame[key]) {
        byGame[key] = { total: 0, seated: 0, no_show: 0, removed: 0, resolved: 0, waits: [] };
      }
      byGame[key].total++;
      if (e.status === 'seated') {
        byGame[key].seated++;
        byGame[key].resolved++;
      } else if (e.status === 'no_show' || e.status === 'passed') {
        byGame[key].no_show++;
        byGame[key].resolved++;
      } else if (e.status === 'removed' || e.status === 'cancelled') {
        byGame[key].removed++;
        byGame[key].resolved++;
      }
      const target = e.seated_at || e.last_called_at;
      if (target && e.created_at) {
        const wt = (new Date(target).getTime() - new Date(e.created_at).getTime()) / 60000;
        if (Number.isFinite(wt) && wt >= 0) byGame[key].waits.push(wt);
      }
    });

    const gameBreakdown = Object.entries(byGame)
      .map(([game, g]) => ({
        game,
        total: g.total,
        seated: g.seated,
        no_show: g.no_show,
        removed: g.removed,
        conversion_rate: g.resolved > 0 ? Math.round((g.seated / g.resolved) * 100) : 0,
        abandonment_rate: g.resolved > 0 ? Math.round(((g.no_show + g.removed) / g.resolved) * 100) : 0,
        avg_wait: g.waits.length > 0 ? Math.round(g.waits.reduce((a, b) => a + b, 0) / g.waits.length) : 0,
      }))
      .sort((a, b) => b.total - a.total);

    // 24-hour demand in VENUE TIMEZONE
    const hourlyDemand = new Array(24).fill(0);
    all.forEach((e) => {
      if (e.created_at) {
        const parts = zonedParts(new Date(e.created_at), timeZone);
        if (parts && parts.hour >= 0 && parts.hour < 24) {
          hourlyDemand[parts.hour]++;
        }
      }
    });

    // Phone coverage using real column player_phone
    const withPhone = all.filter((e) => Boolean(e.player_phone && String(e.player_phone).trim())).length;
    const phoneCoverage = all.length > 0 ? Math.round((withPhone / all.length) * 100) : 0;

    return res.status(200).json({
      success: true,
      data: {
        range: { start, end, label: range, timezone: timeZone },
        summary: {
          total_entries: total,
          currently_waiting: waiting.length,
          currently_called: called.length,
          seated: seated.length,
          no_shows: noShows.length,
          removed: totalRemoved,
          resolved_entries: resolvedCount,
          call_to_seat_rate: callToSeatRate,
          no_show_rate: noShowRate,
          abandonment_rate: abandonmentRate,
          pass_rate: passRate,
          total_passes: totalPasses,
          phone_coverage: phoneCoverage,
        },
        wait_times: {
          average_minutes: avgWaitMinutes,
          median_minutes: medianWait,
          max_minutes: maxWait,
          avg_call_to_seat_minutes: avgResponseMinutes,
        },
        signup_sources: signupSources,
        game_breakdown: gameBreakdown,
        hourly_demand: hourlyDemand,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/waitlist-metrics:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
