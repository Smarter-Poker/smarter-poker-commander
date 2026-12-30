/**
 * Leagues API
 * GET /api/commander/leagues - List all leagues
 * Per API_REFERENCE.md
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { guardStaffOrTvRead } from '../../../src/lib/commander/deviceCredential';
import { tvLeague } from '../../../src/lib/commander/tvLeaderboardRead';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { sanitizeScoringSystemInput, rulesOnly } from '../../../src/lib/commander/leagueConfig';
import { VALID_LEAGUE_STATUSES } from '../../../src/lib/commander/leagueOps';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('leagues/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF_WRITE - requires manager or owner role
export default async function handler(req, res) {
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // 2026-08-20 audit fix: was guardWriteStaff, which returns `true` for GET
    // without verifying anything - the league list (organizer ids, member
    // venues, prize pools) was public.
    // A paired room TV reads its own room's list for the Leaderboard, trimmed (tvLeaderboardRead.js).
    const _g = req.method === 'GET' ? await guardStaffOrTvRead(req, res, getSupabase) : await guardStaff(req, res);
    if (!_g) return;
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'POST') {
      // 2026-12-10 route audit (CMD-D): creating a league (name, season, prize
      // pool) answered any staff session. Only the Leagues page sends this,
      // and it is open to owner, manager, dual rate and floor.
      if (denyUnlessRole(res, _g, SUPERVISOR_ROLES, 'Creating A League')) return;
      return createLeague(req, res, _g);
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'GET And POST Allowed' }
      });
    }

    return listLeagues(req, res, _g);

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

// A league is in scope for a venue when it is stamped with that venue_id or
// lists it in the cross-venue `venues` array. Fail closed when venueId is missing.
export function leagueBelongsToVenue(league, venueId) {
  if (venueId === undefined || venueId === null || venueId === '') return false;
  if (!league || typeof league !== 'object') return false;
  const want = String(venueId);
  if (league.venue_id !== undefined && league.venue_id !== null
      && String(league.venue_id) === want) return true;
  return Array.isArray(league.venues) && league.venues.some(v => String(v) === want);
}

async function listLeagues(req, res, staff) {
  try {
    const { status, limit = 50 } = req.query;
    const staffVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : null;

    if (staffVenueId === null) {
      return res.status(403).json({
        success: false,
        error: { code: 'NO_VENUE', message: 'Staff Account Is Not Assigned To A Venue' }
      });
    }

    // Push venue scoping into SQL BEFORE .limit() so other venues' newer leagues
    // can never push this venue's leagues out of the result window.
    // `venues` is a JSON list ([1996]), so "contains" takes JSON brackets. The
    // filter used the Postgres array form ({1996}); the database rejected it
    // and the Leagues list answered 500 for every room (found 2026-12-07).
    const venueFilter = `venue_id.eq.${Number(staffVenueId)},venues.cs.[${Number(staffVenueId)}]`;
    let query = getSupabase()
      .from('commander_leagues')
      .select(`
        id,
        name,
        description,
        season,
        organizer_id,
        venue_id,
        venues,
        season_start,
        season_end,
        scoring_system,
        prize_pool,
        status,
        created_at
      `);

    if (typeof query.or === 'function') {
      query = query.or(venueFilter);
    } else {
      query = query.eq('venue_id', staffVenueId);
    }

    query = query
      .order('created_at', { ascending: false })
      .limit(Math.min(parseInt(limit, 10) || 50, 500));

    if (status) {
      query = query.eq('status', status);
    }

    const { data: allLeagues, error } = await query;

    if (error) {
      console.warn('Leagues fetch error:', error);
      throw error;
    }

    // Defense-in-depth venue membership check
    const leagues = (allLeagues || []).filter(l => leagueBelongsToVenue(l, staffVenueId));

    // Batch exact player counts, event counts, and accrued pool via single SQL RPC
    // (`commander_league_summaries`) with paged-read fallback for unit test mocks.
    const countByLeague = new Map();
    const eventsCountByLeague = new Map();
    const accruedByLeague = new Map();
    const leagueIds = (leagues || []).map((l) => l.id).filter(Boolean);
    let rpcUsed = false;

    if (leagueIds.length > 0 && typeof getSupabase().rpc === 'function') {
      try {
        const { data: rollups, error: rpcErr } = await getSupabase()
          .rpc('commander_league_summaries', { p_league_ids: leagueIds });
        if (!rpcErr && Array.isArray(rollups)) {
          rpcUsed = true;
          for (const r of rollups) {
            if (!r?.league_id) continue;
            const k = String(r.league_id);
            countByLeague.set(k, Number(r.player_count) || 0);
            eventsCountByLeague.set(k, Number(r.events_count) || 0);
            accruedByLeague.set(k, Number(r.accrued_prize_pool) || 0);
          }
        }
      } catch {
        rpcUsed = false;
      }
    }

    if (!rpcUsed) {
      const eventsByLeague = new Map();
      const LEAGUE_ID_CHUNK = 100;
      for (let i = 0; i < leagueIds.length; i += LEAGUE_ID_CHUNK) {
        const chunk = leagueIds.slice(i, i + LEAGUE_ID_CHUNK);
        try {
          const { rows: standingRows } = await readAllPages(
            () => getSupabase()
              .from('commander_league_standings')
              .select('id, league_id').neq('commander_unlisted', true)
              .in('league_id', chunk),
            { maxRows: 50000 }
          );
          for (const row of standingRows) {
            if (!row?.league_id) continue;
            const key = String(row.league_id);
            countByLeague.set(key, (countByLeague.get(key) || 0) + 1);
          }
        } catch (countErr) {
          console.error('[leagues] player count error:', countErr?.message || countErr);
        }
        try {
          const { rows: eventRows } = await readAllPages(
            () => getSupabase()
              .from('commander_league_event_results')
              .select('id, league_id, tournament_id').neq('commander_unlisted', true)
              .in('league_id', chunk),
            { maxRows: 100000 }
          );
          for (const row of eventRows) {
            if (!row?.league_id || !row?.tournament_id) continue;
            const key = String(row.league_id);
            if (!eventsByLeague.has(key)) eventsByLeague.set(key, new Set());
            eventsByLeague.get(key).add(String(row.tournament_id));
          }
        } catch (eventErr) {
          console.error('[leagues] event count error:', eventErr?.message || eventErr);
        }
      }
      for (const [k, set] of eventsByLeague) eventsCountByLeague.set(k, set.size);
    }

    const enrichedLeagues = (leagues || []).map((league) => ({
      ...league,
      player_count: countByLeague.get(String(league.id)) || 0,
      events_count: eventsCountByLeague.get(String(league.id)) || 0,
      accrued_prize_pool: accruedByLeague.get(String(league.id)) || 0,
    }));

    return res.status(200).json({
      success: true,
      data: { leagues: staff?.isTvDevice ? enrichedLeagues.map(tvLeague) : enrichedLeagues }
    });

  } catch (error) {
    console.warn('Leagues error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Leagues' }
    });
  }
}

async function createLeague(req, res, staff) {
  const { name, description, season, scoring_system, season_start, season_end, prize_pool, venues, status } = req.body || {};

  if (!name || !String(name).trim()) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'League Name Required' }
    });
  }

  if (season_start && season_end && new Date(season_end) < new Date(season_start)) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Season End Must Not Be Before Season Start' }
    });
  }

  const staffVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
    ? staff.venue_id
    : null;

  if (staffVenueId === null) {
    return res.status(403).json({
      success: false,
      error: { code: 'NO_VENUE', message: 'Staff Account Is Not Assigned To A Venue' }
    });
  }

  // Reject cross-venue injection: staff may only create leagues for their own venue.
  const requestedVenues = Array.isArray(venues) ? venues : [];
  if (requestedVenues.some(v => String(v) !== String(staffVenueId))) {
    return res.status(403).json({
      success: false,
      error: { code: 'WRONG_VENUE', message: 'Cannot Create A League For A Different Venue' }
    });
  }
  const venueList = [staffVenueId];

  let parsedPrizePool = null;
  if (prize_pool !== undefined && prize_pool !== null && prize_pool !== '') {
    const num = Number(prize_pool);
    if (!Number.isFinite(num) || num < 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Prize Pool Must Be Zero Or Greater' }
      });
    }
    parsedPrizePool = num;
  }

  try {
    // Use verified staff user_id when present (works on PIN-only terminals without calling getUser).
    const organizerId = (staff && typeof staff === 'object') ? (staff.user_id || null) : null;

    // A new league (including a Duplicate of an old one) starts with the rules
    // only: no inherited merges, moves, cancelled weeks or lock.
    const cleanScoring = rulesOnly(scoring_system);
    const createStatus = status === undefined || status === null || status === '' ? 'active' : String(status);
    if (!VALID_LEAGUE_STATUSES.includes(createStatus)) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid League Status' } });
    }

    const { data: league, error } = await getSupabase()
      .from('commander_leagues')
      .insert({
        name: String(name).trim(),
        description: description ? String(description).trim() : null,
        ...(season !== undefined && season !== null && String(season).trim() ? { season: String(season).trim().slice(0, 80) } : {}),
        organizer_id: organizerId,
        venue_id: staffVenueId,
        scoring_system: cleanScoring,
        season_start: season_start || null,
        season_end: season_end || null,
        prize_pool: parsedPrizePool,
        venues: venueList,
        status: createStatus
      })
      .select()
      .maybeSingle();

    if (error) throw error;
    if (!league) throw new Error('Failed To Create League');

    return res.status(201).json({ success: true, data: { league } });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create league error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Create League' }
    });
  }
}
