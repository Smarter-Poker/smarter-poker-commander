/**
 * Public All-Time Venue League Career Leaderboard (2026-12-15, leagues phase 7)
 * GET /api/public/league-career?venue_id=<int>&limit=50
 * (Also reachable via /api/commander/public/league-career)
 *
 * Aggregates career points, wins, cashes, seasons played, and Hall of Fame titles
 * across all public non-practice leagues for a venue. Names are shortened to
 * first name + last initial (zero PII).
 */
// Auth: PUBLIC - read-only all-time venue league career leaderboard (shortened names only).
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { parseLeagueConfig } from '../../../src/lib/commander/leagueConfig';
import { readHallOfFame } from '../../../src/lib/commander/leagueBoard';
import { buildAllTimeVenueLeaderboard, computeBoardEtag } from '../../../src/lib/commander/leaguePhase7';
import { shortName } from './league-standings';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/league-career');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' } });
    }
    const venueId = Number(req.query.venue_id);
    if (!Number.isFinite(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Required' } });
    }
    const limit = Math.min(200, Math.max(5, Number(req.query.limit) || 50));
    const sb = getSupabase();

    // Support both venue_id column and legacy venues[] array (e.g. venue_id = null, venues = [1996])
    const [{ data: byVenue, error: vErr }, { data: byArray, error: aErr }] = await Promise.all([
      sb.from('commander_leagues')
        .select('id, name, season, status, venue_id, venues, scoring_system')
        .eq('venue_id', venueId)
        .neq('status', 'cancelled')
        .limit(200),
      sb.from('commander_leagues')
        .select('id, name, season, status, venue_id, venues, scoring_system')
        .contains('venues', [venueId])
        .neq('status', 'cancelled')
        .limit(200),
    ]);
    if (vErr) throw vErr;
    if (aErr) throw aErr;

    const leagueMap = new Map();
    for (const l of [...(byVenue || []), ...(byArray || [])]) {
      const cfg = parseLeagueConfig(l.scoring_system);
      if (cfg.practice || !cfg.public_standings) continue;
      leagueMap.set(l.id, l);
    }
    const leagueIds = [...leagueMap.keys()];

    let standingRows = [];
    if (leagueIds.length > 0) {
      for (let i = 0; i < leagueIds.length; i += 25) {
        const chunk = leagueIds.slice(i, i + 25);
        const { rows } = await readAllPages(
          () => sb
            .from('commander_league_standings')
            .select('id, league_id, player_key, player_name, points, events_played, wins, cashes, final_tables, knockouts')
            .in('league_id', chunk),
          { maxRows: 25000 }
        );
        standingRows = standingRows.concat(rows || []);
      }
    }

    const hallOfFame = await readHallOfFame(sb, [venueId]);
    const career = buildAllTimeVenueLeaderboard({
      standingRows,
      hallOfFame,
      limit,
      shortNameFn: shortName,
    }).map((r) => ({
      rank: r.rank,
      name: r.display_name,
      player_name: r.display_name,
      career_points: r.career_points,
      lifetime_points: r.career_points,
      best_season_points: r.best_season_points || 0,
      seasons_played: r.seasons_played,
      events_played: r.events_played,
      wins: r.wins,
      career_wins: r.wins,
      cashes: r.cashes,
      final_tables: r.final_tables,
      career_final_tables: r.final_tables,
      knockouts: r.knockouts,
      championship_titles: r.championship_titles,
      titles: r.championship_titles,
    }));

    const payload = {
      venue_id: venueId,
      seasons_counted: leagueIds.length,
      total_champions: hallOfFame.length,
      leaderboard: career,
      leaders: career,
    };
    const etag = computeBoardEtag(payload);
    res.setHeader('Cache-Control', 'public, s-maxage=120, stale-while-revalidate=300');
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    return res.status(200).json({ success: true, data: payload });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[public/league-career]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Career Leaderboard Unavailable' } });
    }
  }
}
