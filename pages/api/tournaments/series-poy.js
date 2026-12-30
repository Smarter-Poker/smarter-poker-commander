/**
 * Multi-Event Tournament Series & Player-Of-The-Year (POY) Standings API
 * GET /api/commander/tournaments/series-poy?year=YYYY&formula=wsop_weighted|hendon_log|linear_top10&format=json|csv
 *
 * Aggregates tournament finishes across the requested venue business year using
 * the deterministic seriesPointsEngine and returns structured JSON or a
 * formula-safe CSV download.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { attachPlayerPhotos } from '../../../src/lib/commander/playerPhotos';
import { businessDateKey, yearOfKey, zonedDayStart } from '../../../src/lib/commander/businessDate';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';
import { csvSafeCell } from '../../../src/lib/commander/csvSafe';
import {
  POY_FORMULAS,
  aggregateSeriesLeaderboard,
  formatLeaderboardCsv,
} from '../../../src/lib/commander/seriesPointsEngine';

export { csvSafeCell };
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/series-poy');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function firstQueryParam(val) {
  if (Array.isArray(val)) return val[0] ? String(val[0]).trim() : '';
  return val ? String(val).trim() : '';
}

// Auth: STAFF - verified staff session and venue scope required.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const venueId = firstQueryParam(req.query.venue_id || req.query.venueId) || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Series POY Standings')) return;

    const rawFormula = firstQueryParam(req.query.formula).toLowerCase();
    const formula = rawFormula || 'wsop_weighted';
    if (!Object.prototype.hasOwnProperty.call(POY_FORMULAS, formula)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_FORMULA', message: 'Invalid POY Scoring Formula' },
      });
    }

    const format = firstQueryParam(req.query.format).toLowerCase() === 'csv' ? 'csv' : 'json';
    const rawYear = firstQueryParam(req.query.year);
    const seriesId = firstQueryParam(req.query.series_id || req.query.seriesId);
    const rawLimit = parseInt(firstQueryParam(req.query.limit), 10);
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 100;

    const supabase = getSupabase();
    const timeZone = await fetchVenueTimeZone(supabase, venueId);
    const defaultYear = yearOfKey(businessDateKey(new Date(), timeZone)) || new Date().getFullYear();
    const parsedYear = rawYear ? parseInt(rawYear, 10) : defaultYear;

    if (!Number.isInteger(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_YEAR', message: 'Year Must Be A Valid Four-Digit Year' },
      });
    }

    // Venue-timezone year boundaries via zonedDayStart + fetchVenueTimeZone
    const yearStartIso = zonedDayStart(`${parsedYear}-01-01`, timeZone).toISOString();
    const nextYearStartIso = zonedDayStart(`${parsedYear + 1}-01-01`, timeZone).toISOString();

    const { data: venueRow, error: venueErr } = await supabase
      .from('poker_venues')
      .select('id, name, timezone')
      .eq('id', venueId)
      .maybeSingle();

    if (venueErr) {
      console.error('[tournaments/series-poy] venue query error:', venueErr);
      throw venueErr;
    }

    let rawTournaments;
    try {
      ({ rows: rawTournaments } = await readAllPages(
        () => {
          let tourneyQuery = supabase
            .from('commander_tournaments')
            .select('id, venue_id, name, buyin_amount, buyin_fee, current_entries, scheduled_start, actual_start, ended_at, status, series_id')
            .eq('venue_id', venueId)
            .gte('scheduled_start', yearStartIso)
            .lt('scheduled_start', nextYearStartIso)
            .neq('status', 'cancelled');
          if (seriesId) {
            tourneyQuery = tourneyQuery.eq('series_id', seriesId);
          }
          return tourneyQuery;
        },
        { maxRows: 50000 }
      ));
    } catch (tourneyErr) {
      console.error('[tournaments/series-poy] tournaments query error:', tourneyErr);
      throw tourneyErr;
    }

    const tournaments = sortRows(rawTournaments, [['scheduled_start', 'desc']]);
    const tournamentIds = tournaments.map((t) => t.id);

    const entries = [];
    if (tournamentIds.length > 0) {
      try {
        for (let i = 0; i < tournamentIds.length; i += 100) {
          const chunk = tournamentIds.slice(i, i + 100);
          const { rows: entryRows } = await readAllPages(
            () => supabase
              .from('commander_tournament_entries')
              .select('id, tournament_id, player_id, player_name, status, payout_amount, payout_position, finish_position').neq('commander_unlisted', true)
              .in('tournament_id', chunk)
              .neq('status', 'cancelled'),
            { maxRows: 100000 }
          );
          entries.push(...entryRows);
        }
      } catch (entriesErr) {
        console.error('[tournaments/series-poy] entries query error:', entriesErr);
        throw entriesErr;
      }
    }

    // Enrich missing player names from profiles when player_id is present
    const missingNameIds = [
      ...new Set(
        entries
          .filter((e) => e.player_id && !String(e.player_name || '').trim())
          .map((e) => e.player_id)
      ),
    ];

    const profileMap = {};
    if (missingNameIds.length > 0) {
      try {
        for (let i = 0; i < missingNameIds.length; i += 100) {
          const chunk = missingNameIds.slice(i, i + 100);
          const { rows: profileRows } = await readAllPages(
            () => supabase
              .from('profiles')
              .select('id, display_name, full_name')
              .in('id', chunk),
            { maxRows: 50000 }
          );
          profileRows.forEach((p) => {
            profileMap[p.id] = p.full_name || p.display_name || 'Unknown Player';
          });
        }
      } catch (profilesErr) {
        console.error('[tournaments/series-poy] profiles lookup error:', profilesErr);
      }
    }

    const entryCountByTournament = new Map();
    for (const en of entries) {
      const tid = String(en.tournament_id);
      entryCountByTournament.set(tid, (entryCountByTournament.get(tid) || 0) + 1);
    }

    const events = tournaments.map((t) => ({
      id: t.id,
      name: t.name || 'Tournament',
      buyin: (Number(t.buyin_amount) || 0) + (Number(t.buyin_fee) || 0),
      entries: Math.max(
        Number(t.current_entries) || 0,
        entryCountByTournament.get(String(t.id)) || 0
      ),
    }));

    const results = entries.map((en) => ({
      event_id: en.tournament_id,
      player_id: en.player_id || null,
      player_name: String(en.player_name || '').trim() || profileMap[en.player_id] || 'Unknown Player',
      place: Number(en.finish_position ?? en.payout_position ?? 0),
      prize: Number(en.payout_amount) || 0,
      status: en.status,
    }));

    const leaderboard = aggregateSeriesLeaderboard({
      events,
      results,
      formula,
      limit,
    });

    if (format === 'csv') {
      const csvContent = formatLeaderboardCsv(leaderboard.standings);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="series-poy-${parsedYear}-${leaderboard.formula}.csv"`
      );
      return res.status(200).send(csvContent);
    }

    return res.status(200).json({
      success: true,
      data: {
        year: parsedYear,
        venue: {
          id: venueRow?.id ?? venueId,
          name: venueRow?.name || '',
        },
        formula: leaderboard.formula,
        formula_label: leaderboard.formula_label,
        available_formulas: POY_FORMULAS,
        total_events: leaderboard.total_events,
        total_players: leaderboard.total_players,
        // The engine keys a signed-in player as "id:<profile>"; the board row
        // gains that player's picture and nothing else.
        standings: (await attachPlayerPhotos(
          supabase,
          leaderboard.standings.map((row) => (String(row.player_key || '').startsWith('id:')
            ? { ...row, player_id: String(row.player_key).slice(3) }
            : row)),
        )).map(({ player_id: _pid, ...row }) => row),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.error('[API Error] tournaments/series-poy:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
