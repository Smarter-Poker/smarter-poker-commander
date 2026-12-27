/**
 * Room Intelligence Analytics API
 * GET /api/commander/analytics/room-intelligence?days=7
 *
 * Computes real operational intelligence metrics from live Commander tables:
 *  - Waitlist Abandonment Rate (cancelled/no_show/expired vs seated)
 *  - Live & Period Seat Utilization (occupied seats / available seat capacity)
 *  - Table-Open Velocity (average minutes from game creation to active start & opens/day)
 *
 * Auth: STAFF (`guardManager` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, addDaysToKey, businessDayRange } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { readAllPages, readAllOffsetPages } from '../../../src/lib/commander/pagedRead';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('analytics/room-intelligence');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Pure computation helper for unit testability and deterministic telemetry.
 */
export function computeRoomIntelligence({
  waitlistRows = [],
  waitlistHistoryRows = [],
  tables = [],
  games = [],
  seats = [],
  days = 7,
} = {}) {
  const wl = Array.isArray(waitlistRows) ? waitlistRows : [];
  const hist = Array.isArray(waitlistHistoryRows) ? waitlistHistoryRows : [];
  const tbls = Array.isArray(tables) ? tables : [];
  const gms = Array.isArray(games) ? games : [];
  const sts = Array.isArray(seats) ? seats : [];

  // 1. Waitlist Abandonment Rate
  let seatedCount = 0;
  let abandonedCount = 0;
  let activeWaitingCount = 0;
  let checkedInCount = 0;

  for (const w of wl) {
    const st = String(w?.status || '').toLowerCase();
    if (w?.checked_in_at) checkedInCount += 1;
    if (st === 'seated') seatedCount += 1;
    else if (['no_show', 'cancelled', 'removed', 'expired'].includes(st)) abandonedCount += 1;
    else if (['waiting', 'called'].includes(st)) activeWaitingCount += 1;
  }

  for (const h of hist) {
    if (h?.was_seated === true) seatedCount += 1;
    else if (h?.was_seated === false) abandonedCount += 1;
  }

  const totalResolved = seatedCount + abandonedCount;
  const abandonmentRatePct = totalResolved > 0
    ? Math.round((abandonedCount / totalResolved) * 1000) / 10
    : 0;
  const conversionRatePct = totalResolved > 0
    ? Math.round((seatedCount / totalResolved) * 1000) / 10
    : 0;

  // 2. Seat Utilization
  const activeTables = tbls.filter((t) => String(t?.status || '').toLowerCase() === 'in_use');
  const totalRoomSeatCapacity = tbls.reduce((s, t) => s + (Number(t?.max_seats) || 9), 0);
  const activeTableSeatCapacity = activeTables.reduce((s, t) => s + (Number(t?.max_seats) || 9), 0);
  const occupiedSeatsFromSeatRows = sts.filter((s) =>
    ['occupied', 'seated', 'active'].includes(String(s?.status || '').toLowerCase())
  ).length;
  const runningGames = gms.filter((g) => ['running', 'active'].includes(String(g?.status || '').toLowerCase()));
  const occupiedSeatsFromGames = runningGames.reduce((s, g) => s + (Number(g?.current_players) || 0), 0);
  const occupiedSeats = Math.max(occupiedSeatsFromSeatRows, occupiedSeatsFromGames);

  const activeSeatUtilizationPct = activeTableSeatCapacity > 0
    ? Math.min(100, Math.round((occupiedSeats / activeTableSeatCapacity) * 1000) / 10)
    : 0;
  const roomCapacityUtilizationPct = totalRoomSeatCapacity > 0
    ? Math.min(100, Math.round((occupiedSeats / totalRoomSeatCapacity) * 1000) / 10)
    : 0;

  // 3. Table-Open Velocity
  const openDurationsMin = [];
  for (const g of gms) {
    if (g?.created_at && g?.started_at) {
      const diffMin = (Date.parse(g.started_at) - Date.parse(g.created_at)) / 60000;
      if (Number.isFinite(diffMin) && diffMin >= 0 && diffMin <= 360) {
        openDurationsMin.push(diffMin);
      }
    }
  }
  const avgMinutesToOpen = openDurationsMin.length > 0
    ? Math.round((openDurationsMin.reduce((s, v) => s + v, 0) / openDurationsMin.length) * 10) / 10
    : 0;
  const safeDays = Math.max(1, Number(days) || 7);
  const tablesOpenedPerDay = Math.round((gms.length / safeDays) * 10) / 10;

  return {
    period_days: safeDays,
    waitlist: {
      total_resolved: totalResolved,
      seated_count: seatedCount,
      abandoned_count: abandonedCount,
      active_waiting_count: activeWaitingCount,
      checked_in_count: checkedInCount,
      abandonment_rate_pct: abandonmentRatePct,
      conversion_rate_pct: conversionRatePct,
    },
    utilization: {
      total_tables: tbls.length,
      active_tables: activeTables.length,
      occupied_seats: occupiedSeats,
      active_seat_capacity: activeTableSeatCapacity,
      total_seat_capacity: totalRoomSeatCapacity,
      active_seat_utilization_pct: activeSeatUtilizationPct,
      room_capacity_utilization_pct: roomCapacityUtilizationPct,
    },
    velocity: {
      games_opened_in_period: gms.length,
      tables_opened_per_day: tablesOpenedPerDay,
      avg_minutes_to_open: avgMinutesToOpen,
    },
  };
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardManager(req, res);
    if (!staff) return;

    const rawVenueId = req.query?.venue_id ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const days = Math.max(1, Math.min(90, parseInt(req.query?.days, 10) || 7));
    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId)
      .catch(() => ({ timeZone: 'America/Chicago', rolloverHour: 0 }));
    const endKey = businessDateKey(new Date(), timeZone, rolloverHour);
    const startKey = addDaysToKey(endKey, -(days - 1));
    const startIso = businessDayRange(startKey, timeZone, rolloverHour).start;

    const [waitlistRes, historyRes, tablesRes, gamesRes, seatsRes, rollupRpcRes] = await timer.time('db', () =>
      Promise.all([
        readAllPages(
          () => supabase
            .from('commander_waitlist')
            .select('id, status, signup_method, created_at, seated_at, checked_in_at')
            .eq('venue_id', venueId)
            .gte('created_at', startIso),
          { maxRows: 50000 }
        ).then(({ rows }) => ({ data: rows, error: null }), (error) => ({ data: null, error })),
        readAllPages(
          () => supabase
            .from('commander_waitlist_history')
            .select('id, wait_time_minutes, was_seated, signup_method, created_at')
            .eq('venue_id', venueId)
            .gte('created_at', startIso),
          { maxRows: 50000 }
        ).then(({ rows }) => ({ data: rows, error: null }), (error) => ({ data: null, error })),
        readAllPages(
          () => supabase
            .from('commander_tables')
            .select('id, table_number, max_seats, status')
            .eq('venue_id', venueId),
          { maxRows: 50000 }
        ).then(({ rows }) => ({ data: rows, error: null }), (error) => ({ data: null, error })),
        readAllPages(
          () => supabase
            .from('commander_games')
            .select('id, table_id, game_type, stakes, current_players, max_players, status, created_at, started_at, closed_at')
            .eq('venue_id', venueId)
            .gte('created_at', startIso),
          { maxRows: 50000 }
        ).then(({ rows }) => ({ data: rows, error: null }), (error) => ({ data: null, error })),
        readAllOffsetPages(
          () => supabase
            .from('commander_table_seats')
            .select('table_number, seat_number, status')
            .eq('venue_id', venueId)
            .in('status', ['occupied', 'seated', 'active']),
          { orderColumns: [['table_number', true], ['seat_number', true]], maxRows: 50000 }
        ).then(({ rows }) => ({ data: rows, error: null }), (error) => ({ data: null, error })),
        typeof supabase.rpc === 'function'
          ? Promise.resolve(
              supabase.rpc('commander_analytics_venue_rollup', {
                p_venue_id: Number(venueId),
                p_days: days,
              })
            ).catch((error) => ({ data: null, error }))
          : Promise.resolve({ data: null, error: null }),
      ])
    );

    if (waitlistRes.error || tablesRes.error || gamesRes.error) {
      console.error('[analytics/room-intelligence] Core floor queries failed:', {
        waitlist: waitlistRes.error?.message,
        tables: tablesRes.error?.message,
        games: gamesRes.error?.message,
      });
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Room Intelligence Data' },
      });
    }
    if (historyRes.error) console.warn('[analytics/room-intelligence] History query warning:', historyRes.error.message);
    if (seatsRes.error) console.warn('[analytics/room-intelligence] Seats query warning:', seatsRes.error.message);
    if (rollupRpcRes?.error) console.warn('[analytics/room-intelligence] Rollup RPC warning:', rollupRpcRes.error.message);

    const intelligence = computeRoomIntelligence({
      waitlistRows: waitlistRes.data || [],
      waitlistHistoryRows: historyRes.data || [],
      tables: tablesRes.data || [],
      games: gamesRes.data || [],
      seats: seatsRes.data || [],
      days,
    });
    const venueRollup = rollupRpcRes?.data && typeof rollupRpcRes.data === 'object' ? rollupRpcRes.data : null;

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        date_range: { start: startKey, end: endKey, time_zone: timeZone },
        ...intelligence,
        ...(venueRollup ? { venue_rollup: venueRollup } : {}),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[analytics/room-intelligence] Error reporting failed:', _loggingErr?.message || _loggingErr); }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
