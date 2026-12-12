/**
 * End-of-shift floor report (2026-12-11).
 * GET /api/commander/reports/floor-shift?venue_id=...&date=YYYY-MM-DD
 *     [&start_time=HH:MM&end_time=HH:MM][&push_interval_minutes=30]
 *
 * For one venue business day (default: the current one), or one shift of it
 * given as venue wall-clock times:
 *  - floor calls: counts by status and reason; median and 90th percentile
 *    time to claim and time to resolve (from resolved_at, stamped by trigger
 *    20261211201000_commander_floor_call_resolved_at);
 *  - dealer pushes on time vs late: gaps between dealer starts on the same
 *    table (commander_dealer_rotations.started_at) against the push interval
 *    (no venue setting stores one: Dealer Rotation's 30 minutes unless the
 *    request names another, 15 to 60) plus 5 minutes' grace;
 *  - must-move fill times: from the time session that ended on the receiving
 *    table to the must_move_transfer that filled the seat;
 *  - table occupancy by hour: tables with a game open, and average seated
 *    players from time sessions.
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

export function clampPushInterval(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_PUSH_INTERVAL_MINUTES;
  return Math.max(15, Math.min(60, Math.round(n)));
}

// Each source is read 1,000 rows a page until done (r3 sweep 2026-12-11). It
// was one request with .limit(5000), which PostgREST cuts to 1,000 rows, so a
// busy shift's calls, pushes or the 24-hour session lookback lost rows.
async function read(label, unavailable, factory) {
  try {
    const { data, error } = await readAllPages(factory)
      .then((r) => ({ data: r.rows, error: null }), (e) => ({ data: null, error: e }));
    if (error) {
      console.error('[reports/floor-shift] read failed', { source: label, message: error.message });
      unavailable.push(label);
      return [];
    }
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('[reports/floor-shift] read threw', { source: label, message: err?.message });
    unavailable.push(label);
    return [];
  }
}

const overlaps = (row, startCol, endCol, start, end) => {
  const s = new Date(row?.[startCol[0]] || row?.[startCol[1]] || 0).getTime();
  const e = row?.[endCol] ? new Date(row[endCol]).getTime() : Infinity;
  return s < new Date(end).getTime() && e > new Date(start).getTime();
};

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
    const lookback = new Date(new Date(start).getTime() - LOOKBACK_MS).toISOString();
    const fillLookback = new Date(new Date(start).getTime() - MUST_MOVE_FILL_WINDOW_MINUTES * 60000).toISOString();
    const interval = clampPushInterval(req.query?.push_interval_minutes);
    const unavailable = [];

    const [calls, rotations, transfers, sessions, games] = await Promise.all([
      read('Floor Calls', unavailable, () => sb.from('commander_floor_calls')
        .select('id, table_number, reason, priority, status, created_at, responded_at, resolved_at, responded_by')
        .eq('venue_id', venueId).gte('created_at', start).lt('created_at', end)),
      read('Dealer Rotations', unavailable, () => sb.from('commander_dealer_rotations')
        .select('id, dealer_name, table_id, table_number, started_at, ended_at')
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
        unavailable,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[reports/floor-shift] error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Could Not Load The Floor Report' });
  }
}
