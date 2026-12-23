/**
 * Daily Reports API
 * GET /api/commander/reports/daily?venue_id=X&date=YYYY-MM-DD
 * Returns full venue-timezone daily floor operations report:
 * games by stakes, active/peak tables, player/table sessions, tournaments, waitlist, comps, hourly breakdown.
 */
// Auth: STAFF (guardManager) - venue manager or owner daily floor report
import { visitsWithoutSeatClock } from '../../../src/lib/commander/visitsWithoutSeatClock';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange, isDateKey, zonedParts } from '../../../src/lib/commander/businessDate';
import { tournamentMoney, TOURNAMENT_ENTRY_MONEY_COLUMNS } from '../../../src/lib/commander/tournamentMoney';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { isCompAwardReversal } from '../../../src/lib/commander/compVoids';
import { readVenueAdjustmentsDelta } from '../../../src/lib/commander/accountingPeriodLock';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { computeLeagueEscrowReconciliation, loadVenueLeagueEscrowSummary } from '../../../src/lib/commander/leagueEscrow';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/daily');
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

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const staff = await guardManager(req, res);
    if (!staff) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const { date } = req.query;
    const venueId = req.query.venue_id || staff.venue_id;

    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Daily Report')) return;

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venueId);
    const reportDate = isDateKey(date) ? date : businessDateKey(new Date(), timeZone, rolloverHour);
    const day = businessDayRange(reportDate, timeZone, rolloverHour);
    if (!day) {
      return res.status(400).json({ success: false, error: 'Invalid Report Date' });
    }
    const startOfDay = day.start;
    const endOfDay = new Date(new Date(day.end).getTime() - 1).toISOString();
    const windowEndMs = Math.min(Date.now(), new Date(day.end).getTime());

    // Every source is read 1,000 rows a page until done (r3 sweep 2026-12-11):
    // each was one .limit(5000) request, which PostgREST cuts to 1,000 rows,
    // so a busy day's sessions, waitlist and comps undercounted silently.
    const paged = (buildQuery) => readAllPages(buildQuery)
      .then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error }));
    const [gamesRes, playerSessionsRes, tableSessionsRes, tournamentsRes, waitlistRes, compsRes, adjustmentsSummary] = await Promise.all([
      paged(() => getSupabase()
        .from('commander_games')
        .select('id, game_type, stakes, status, table_id, current_players, max_players, started_at, closed_at, created_at')
        .eq('venue_id', venueId)
        // Every game open at some point in the day, not only the ones created
        // in it: a table opened before the rollover and still dealing was
        // missing from the day's peak tables and stakes list.
        .lte('created_at', endOfDay)
        .or(`closed_at.is.null,closed_at.gte.${startOfDay}`)),
      paged(() => getSupabase()
        .from('commander_player_sessions')
        .select('id, player_id, check_in_at, check_out_at, total_time_minutes')
        .eq('venue_id', venueId)
        .gte('check_in_at', startOfDay)
        .lte('check_in_at', endOfDay)),
      paged(() => getSupabase()
        .from('commander_table_sessions')
        .select('id, table_number, member_id, player_name, started_at, ended_at, status')
        .eq('venue_id', venueId)
        .gte('started_at', startOfDay)
        .lte('started_at', endOfDay)),
      paged(() => getSupabase()
        .from('commander_tournaments')
        .select('id, name, buyin_amount, buyin_fee, rebuy_amount, addon_amount, current_entries, actual_prizepool, guaranteed_pool, status, scheduled_start')
        .eq('venue_id', venueId)
        .gte('scheduled_start', startOfDay)
        .lte('scheduled_start', endOfDay)),
      paged(() => getSupabase()
        .from('commander_waitlist')
        .select('id, status, created_at, seated_at, player_id, player_name')
        .eq('venue_id', venueId)
        .or(`and(created_at.gte.${startOfDay},created_at.lte.${endOfDay}),and(seated_at.gte.${startOfDay},seated_at.lte.${endOfDay})`)),
      paged(() => getSupabase()
        .from('commander_member_comp_log')
        .select('id, type, amount')
        .eq('venue_id', venueId)
        .gte('created_at', startOfDay)
        .lte('created_at', endOfDay)),
      readVenueAdjustmentsDelta(getSupabase(), venueId, reportDate, reportDate),
    ]);

    if (gamesRes.error) throw gamesRes.error;
    if (playerSessionsRes.error) throw playerSessionsRes.error;
    if (tableSessionsRes.error) throw tableSessionsRes.error;
    if (tournamentsRes.error) throw tournamentsRes.error;
    if (waitlistRes.error) throw waitlistRes.error;
    if (compsRes.error) throw compsRes.error;

    // A game marked closed with no closed_at has no knowable end; it is left
    // out instead of counting as open on every later day (same rule as
    // gamesAsTableIntervals in periodMetrics.js).
    const games = (gamesRes.data || []).filter((g) => g && !(g.status === 'closed' && !g.closed_at));
    const playerSessions = playerSessionsRes.data || [];
    const tableSessions = tableSessionsRes.data || [];
    const tournaments = tournamentsRes.data || [];
    // One shared rule for tournament money (src/lib/commander/tournamentMoney.js).
    // This report used the entry counter times the fee and ignored rebuys.
    let tournamentEntryRows = [];
    if (tournaments.length > 0) {
      const ids = tournaments.map((t) => t.id);
      for (let i = 0; i < ids.length; i += 100) {
        const { rows } = await readAllPages(() => getSupabase()
          .from('commander_tournament_entries')
          .select(TOURNAMENT_ENTRY_MONEY_COLUMNS)
          .in('tournament_id', ids.slice(i, i + 100)));
        tournamentEntryRows.push(...rows);
      }
    }
    const tm = tournamentMoney(tournaments, tournamentEntryRows);
    const inDay = (stamp) => Boolean(stamp) && stamp >= startOfDay && stamp <= endOfDay;
    const waitlistRows = waitlistRes.data || [];
    const waitlistEntries = waitlistRows.filter((w) => inDay(new Date(w.created_at).toISOString()));
    const deskSeatings = waitlistRows.filter((w) => w.seated_at && inDay(new Date(w.seated_at).toISOString()));
    const compTxns = Array.isArray(compsRes.data) ? compsRes.data : [];

    const unclockedVisits = await visitsWithoutSeatClock(getSupabase(), venueId, playerSessions, tableSessions);

    // Combine unique player counts across player_sessions and table_sessions
    const playerKeys = new Set();
    unclockedVisits.forEach((s) => {
      if (s.player_id) playerKeys.add(`p:${s.player_id}`);
      else playerKeys.add(`ps:${s.id}`);
    });
    // Keyed by name first, as the Reports summary does, so a timed seat and a
    // desk seating of the same player count once.
    tableSessions.forEach((s) => {
      if (s.player_name) playerKeys.add(`n:${String(s.player_name).toLowerCase()}`);
      else if (s.member_id) playerKeys.add(`m:${s.member_id}`);
      else playerKeys.add(`ts:${s.id}`);
    });
    // A rake room seats from the waitlist desk with no timed session. Those
    // players were missing here, so the Daily Summary read 0 players on a day
    // the Reports Hub counted them (the hub was fixed on 2026-12-08).
    deskSeatings.forEach((w) => {
      if (w.player_name) playerKeys.add(`n:${String(w.player_name).toLowerCase()}`);
      else if (w.player_id) playerKeys.add(`u:${w.player_id}`);
    });

    // Total play hours: every seat clock, plus visits of players with no clock.
    const visitHours = unclockedVisits.reduce((sum, s) => {
      if (s.check_out_at && s.check_in_at) {
        const hrs = (new Date(s.check_out_at).getTime() - new Date(s.check_in_at).getTime()) / 3600000;
        return sum + Math.max(0, hrs);
      }
      if (s.total_time_minutes) return sum + (Number(s.total_time_minutes) / 60);
      return sum;
    }, 0);
    const totalHours = tableSessions.reduce((sum, s) => {
      if (!s.started_at) return sum;
      const sMs = new Date(s.started_at).getTime();
      const eMs = s.ended_at ? Math.min(new Date(s.ended_at).getTime(), windowEndMs) : windowEndMs;
      if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) return sum;
      return sum + ((eMs - sMs) / 3600000);
    }, visitHours);

    // Group games by stakes (track game table_ids and session table_numbers separately to avoid 2x peak_tables inflation)
    const gamesByStakes = {};
    const gameTableIds = new Set();
    const sessionTableNums = new Set();
    games.forEach((game) => {
      const label = `${game.game_type ? `${String(game.game_type).toUpperCase()} ` : ''}${game.stakes || 'Unknown'}`.trim();
      if (!gamesByStakes[label]) {
        gamesByStakes[label] = { count: 0, tables: new Set() };
      }
      gamesByStakes[label].count++;
      if (game.table_id) {
        gamesByStakes[label].tables.add(game.table_id);
        gameTableIds.add(String(game.table_id));
      }
    });
    tableSessions.forEach((s) => {
      if (s.table_number !== null && s.table_number !== undefined) {
        sessionTableNums.add(String(s.table_number));
      }
    });

    const peakTables = Math.max(gameTableIds.size, sessionTableNums.size, games.filter((g) => g.status === 'running').length);

    // Hourly breakdown in VENUE TIMEZONE
    const hourlyData = Array.from({ length: 24 }, (_, hour) => ({ hour, players: 0, tables: new Set() }));
    const sessionFeed = tableSessions.length > 0 ? tableSessions : playerSessions;
    sessionFeed.forEach((s) => {
      const ts = s.started_at || s.check_in_at;
      if (!ts) return;
      const parts = zonedParts(new Date(ts), timeZone);
      if (parts && parts.hour >= 0 && parts.hour < 24) {
        hourlyData[parts.hour].players++;
        if (s.table_number !== null && s.table_number !== undefined) {
          hourlyData[parts.hour].tables.add(s.table_number);
        }
      }
    });

    // Comps summary
    const compAwards = compTxns.filter((c) => c.type === 'award' || c.type === 'auto_hourly' || !c.type);
    const compVoids = compTxns.filter((c) => isCompAwardReversal(c));
    const compsIssued = roundMoney(compAwards.reduce((s, c) => s + Math.abs(parseFloat(c.amount) || 0), 0));
    const compsVoided = roundMoney(compVoids.reduce((s, c) => s + Math.abs(parseFloat(c.amount) || 0), 0));
    const compsNet = roundMoney(Math.max(0, compsIssued - compsVoided));

    const tournamentFeesEstimate = tm.fees;
    const adjustmentsNetDelta = adjustmentsSummary?.adjustments_net_delta || 0;
    const adjustedTournamentFees = roundMoney(
      tournamentFeesEstimate + (Number(adjustmentsSummary?.by_category?.tournament_fee_adjustment) || 0)
    );

    let leagueEscrow = null;
    try {
      leagueEscrow = await loadVenueLeagueEscrowSummary(getSupabase(), venueId, {
        sinceIso: day.start,
        untilIso: day.end,
      });
    } catch (escrowErr) {
      console.warn('[reports/daily] league escrow summary unavailable:', escrowErr?.message || escrowErr);
      const fallback = computeLeagueEscrowReconciliation();
      leagueEscrow = { ...fallback, period_filtered: true, cumulative: fallback };
    }

    const report = {
      date: reportDate,
      venue_id: venueId,
      timezone: timeZone,
      league_escrow: leagueEscrow,
      summary: {
        total_players: playerKeys.size,
        total_sessions: Math.max(playerSessions.length, tableSessions.length),
        total_hours: round1(totalHours),
        peak_tables: peakTables,
        active_games: games.filter((g) => g.status === 'running').length,
        tournaments_run: tm.events_run,
        tournaments_scheduled: tm.events,
        tournament_fees: tournamentFeesEstimate,
        adjusted_tournament_fees: adjustedTournamentFees,
        adjustments_net_delta: adjustmentsNetDelta,
        adjustments_count: adjustmentsSummary?.adjustments_count || 0,
        waitlist_joins: waitlistEntries.length,
        waitlist_seated: waitlistEntries.filter((w) => w.status === 'seated').length,
        comps_issued: compsIssued,
        comps_voided: compsVoided,
        comps_net: compsNet,
      },
      manager_adjustments: adjustmentsSummary,
      gamesByStakes: Object.entries(gamesByStakes).map(([stakes, g]) => ({
        stakes,
        tables_run: Math.max(g.tables.size, g.count),
        sessions: g.count,
      })),
      // Cancelled events carry no money and are not part of the day.
      tournaments: tournaments.filter((t) => tm.perEvent.has(String(t.id))).map((t) => ({
        id: t.id,
        name: t.name,
        buyin: Number(t.buyin_amount) || 0,
        fee: Number(t.buyin_fee) || 0,
        entries: tm.perEvent.get(String(t.id))?.entries ?? 0,
        fees_collected: tm.perEvent.get(String(t.id))?.fees ?? 0,
        // What the day's entries put in the pool, or the guarantee when it is
        // larger. actual_prizepool is rarely set, so a non-guaranteed event
        // printed "$0.00" beside its entries.
        prizepool: Number(t.actual_prizepool) > 0
          ? Number(t.actual_prizepool)
          : Math.max(tm.perEvent.get(String(t.id))?.prize_pool ?? 0, Number(t.guaranteed_pool) || 0),
        status: t.status,
      })),
      comps: {
        issued: compsIssued,
        voided: compsVoided,
        net: compsNet,
        award_count: compAwards.length,
        void_count: compVoids.length,
      },
      hourlyBreakdown: hourlyData.map((h) => ({
        hour: h.hour,
        players: h.players,
        tables: h.tables.size,
      })),
    };

    return res.status(200).json({ success: true, data: { report } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/daily:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
