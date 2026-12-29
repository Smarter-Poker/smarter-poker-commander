/**
 * Public League Standings Feed (2026-12-13, leagues phase 2)
 * GET /api/public/league-standings?league_id=<uuid>
 * (Also reachable via /api/commander/public/league-standings)
 *
 * Powers the embeddable live standings widget a room drops on its own
 * website. Answers only for a public league whose owner left "Public
 * Standings" on. Names are shortened to first name and last initial; no ids,
 * no earnings, no avatars.
 */
// Auth: PUBLIC - read-only league standings widget feed (shortened names only).
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { loadLeagueBoard } from '../../../src/lib/commander/leagueBoard';
import { rulesOnly } from '../../../src/lib/commander/leagueConfig';
import { csvSafeCell } from '../../../src/lib/commander/csvSafe';
import { buildBiggestMoversAndBubbleWatch, computeBoardEtag, etagMatches, formatPublicStandingsCsv } from '../../../src/lib/commander/leaguePhase7';

export { csvSafeCell };
import { PUBLIC_LEAGUE_STATUSES } from '../leagues/active';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/league-standings');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** "Michael Smith" -> "Michael S." ; single names pass through. */
export function shortName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Player';
  if (parts.length === 1) return parts[0].slice(0, 24);
  return `${parts[0].slice(0, 24)} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' } });
    }
    const id = String(req.query.league_id || '');
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });
    }
    const board = await loadLeagueBoard(getSupabase(), id, { sync: false, limit: 100, includeIntegrity: false, useCache: true });
    if (!board || board.config.practice || !PUBLIC_LEAGUE_STATUSES.includes(String(board.league.status || '').toLowerCase()) || !board.config.public_standings) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });
    }
    if (board.summary?.exclusion_check_failed) {
      return res.status(503).json({ success: false, error: { code: 'RG_CHECK_UNAVAILABLE', message: 'Standings Temporarily Unavailable' } });
    }
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=120');
    const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 25));
    const standingsOut = board.standings.slice(0, limit).map(s => ({
      rank: s.rank,
      rank_delta: s.rank_delta,
      name: shortName(s.player_name),
      points: Number(s.points) || 0,
      events_played: Number(s.events_played) || 0,
      wins: Number(s.wins) || 0,
      qualified: Boolean(s.qualified),
      clinched: Boolean(s.clinched),
      team_name: s.team_name || null,
      division: s.division || 'open',
      wildcard_seat: Boolean(s.wildcard_seat),
      defending_champion: Boolean(s.defending_champion),
      badges: Array.isArray(s.badges) ? s.badges : [],
    }));

    if (String(req.query.format || '').toLowerCase() === 'csv') {
      const safeName = String(board.league.name || 'league').replace(/[^a-z0-9_-]+/gi, '-').slice(0, 48).toLowerCase() || 'league';
      const csv = formatPublicStandingsCsv(standingsOut);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}-standings.csv"`);
      return res.status(200).send(csv);
    }

    const resolvedVenueId = board.league.venue_id
      ?? (Array.isArray(board.league.venues) ? board.league.venues.map(Number).find((n) => Number.isFinite(n) && n > 0) : null)
      ?? null;
    const bubbleWatch = buildBiggestMoversAndBubbleWatch(board.standings, board.summary.cut_line_rank, { limit: 5, shortNameFn: shortName });
    const dataPayload = {
      league: {
        id: board.league.id,
        venue_id: resolvedVenueId,
        venues: Array.isArray(board.league.venues) ? board.league.venues : (resolvedVenueId ? [resolvedVenueId] : []),
        name: board.league.name,
        season: board.league.season || '',
        status: board.league.status,
        scoring_label: board.summary.scoring_label,
        scoring_rules: rulesOnly(board.league.scoring_system),
        championship_name: board.config.championship_enabled ? board.config.championship_name : null,
        sponsor: board.config.sponsor,
      },
      summary: {
        total_events: board.summary.total_events,
        planned_events: board.summary.planned_events,
        total_players: board.summary.total_players,
        cut_line_rank: board.summary.cut_line_rank,
        cut_line_points: board.summary.cut_line_points ?? null,
        prize_pool: board.summary.prize_pool,
      },
      standings: standingsOut,
      bubble_watch: bubbleWatch,
    };
    const etag = computeBoardEtag(dataPayload);
    res.setHeader('ETag', etag);
    if (etagMatches(req.headers['if-none-match'], etag)) {
      return res.status(304).end();
    }
    return res.status(200).json({
      success: true,
      data: {
        ...dataPayload,
        updated_at: new Date().toISOString(),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Standings Unavailable' } });
  }
}
