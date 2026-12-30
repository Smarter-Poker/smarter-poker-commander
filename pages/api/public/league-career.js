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
import { buildAllTimeVenueLeaderboard, computeBoardEtag, etagMatches, normalizeExcludedIdsSet } from '../../../src/lib/commander/leaguePhase7';
import { getExcludedPlayerIdsForVenue } from '../../../src/lib/commander/selfExclusionGuard';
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

/**
 * One venue's all-time career rows, ranked, with their player_key. Shared with
 * the staff route (api/leagues/career), which is the only one that adds pictures.
 */
export async function readVenueCareer(sb, venueId, limit) {
  // Support both venue_id column and legacy jsonb venues[] array (e.g. venue_id = null, venues = [1996])
  const venueFilter = `venue_id.eq.${Number(venueId)},venues.cs.[${Number(venueId)}]`;
  const { data: leagues, error: lErr } = await sb
    .from('commander_leagues')
    .select('id, name, season, status, venue_id, venues, scoring_system')
    .or(venueFilter)
    .neq('status', 'cancelled')
    .limit(200);
  if (lErr) throw lErr;

  const leagueMap = new Map();
  for (const l of leagues || []) {
    const cfg = parseLeagueConfig(l.scoring_system);
    if (cfg.practice || !cfg.public_standings) continue;
    leagueMap.set(l.id, l);
  }
  const leagueIds = [...leagueMap.keys()];

  // Fail-closed RG self-exclusion check: excluded patrons never appear on public career boards
  let excludedSet;
  try {
    excludedSet = normalizeExcludedIdsSet(await getExcludedPlayerIdsForVenue(sb, venueId));
  } catch {
    return { unavailable: true };
  }

  let standingRows = [];
  if (leagueIds.length > 0) {
    for (let i = 0; i < leagueIds.length; i += 25) {
      const chunk = leagueIds.slice(i, i + 25);
      const { rows } = await readAllPages(
        () => sb
          .from('commander_league_standings')
          .select('id, league_id, player_key, player_id, member_id, player_name, points, events_played, wins, cashes, earnings, final_tables, knockouts').neq('commander_unlisted', true)
          .in('league_id', chunk),
        { maxRows: 25000 }
      );
      standingRows = standingRows.concat(rows || []);
    }
  }

  const filteredStandingRows = standingRows.filter((r) => {
    const pid = r.player_id || (String(r.player_key || '').startsWith('p:') ? String(r.player_key).slice(2) : null);
    const mid = r.member_id || (String(r.player_key || '').startsWith('m:') ? String(r.player_key).slice(2) : null);
    if (pid && excludedSet.has(String(pid))) return false;
    if (mid && excludedSet.has(String(mid))) return false;
    return true;
  });

  const hallOfFame = (await readHallOfFame(sb, [venueId])).filter((h) => {
    const ck = String(h?.champion_key || '');
    const rawId = ck.startsWith('p:') || ck.startsWith('m:') ? ck.slice(2) : ck;
    return !rawId || !excludedSet.has(rawId);
  });
  const rows = buildAllTimeVenueLeaderboard({
    standingRows: filteredStandingRows,
    hallOfFame,
    limit,
    shortNameFn: shortName,
  });
  const seasons = [...leagueMap.values()].map((l) => ({
    id: l.id,
    name: l.name || 'Poker League',
    season: l.season || '',
    status: l.status || 'active',
  }));
  return {
    rows,
    seasonsCounted: leagueIds.length,
    totalChampions: hallOfFame.length,
    hallOfFame,
    seasons,
  };
}

/** The public shape of one career row: shortened name, no ids. */
export function publicCareerRow(r) {
  const careerEarnings = Math.max(0, Math.round((Number(r.career_earnings ?? r.earnings) || 0) * 100) / 100);
  return {
    rank: r.rank,
    name: r.display_name,
    player_name: r.display_name,
    career_points: r.career_points,
    lifetime_points: r.career_points,
    best_season_points: r.best_season_points || 0,
    career_earnings: careerEarnings,
    earnings: careerEarnings,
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
  };
}

/** The public shape of one Hall of Fame archive entry: shortened names, no ids. */
export function publicHallOfFameRow(h) {
  const podium = Array.isArray(h?.podium)
    ? h.podium.slice(0, 3).map((p, idx) => ({
        place: Number(p?.place) || idx + 1,
        player_name: shortName(p?.player_name || p?.name || 'Player'),
        points: Number(p?.points) || 0,
        prize: Math.max(0, Number(p?.prize ?? p?.amount) || 0),
      }))
    : [];
  return {
    id: h?.id || null,
    league_id: h?.league_id || null,
    league_name: h?.league_name || 'Poker League',
    season_label: h?.season_label || '',
    champion_name: shortName(h?.champion_name || 'Champion'),
    points: Number(h?.points) || 0,
    prize_won: Math.max(0, Number(h?.prize_won) || 0),
    podium,
    archived_at: h?.archived_at || null,
  };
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

    const result = await readVenueCareer(sb, venueId, limit);
    if (result.unavailable) {
      return res.status(503).json({ success: false, error: { code: 'RG_CHECK_UNAVAILABLE', message: 'Career Leaderboard Temporarily Unavailable' } });
    }
    const career = result.rows.map(publicCareerRow);
    const hallOfFame = (result.hallOfFame || []).map(publicHallOfFameRow);

    const payload = {
      venue_id: venueId,
      seasons_counted: result.seasonsCounted,
      total_champions: result.totalChampions,
      career_leaders: career,
      leaderboard: career,
      leaders: career,
      hall_of_fame: hallOfFame,
      seasons: result.seasons || [],
    };
    const etag = computeBoardEtag(payload);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('ETag', etag);
    if (etagMatches(req.headers['if-none-match'], etag)) {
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
