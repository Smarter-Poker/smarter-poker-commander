/**
 * Smarter.Poker League Rankings (2026-12-13, leagues phase 6)
 * GET /api/public/league-rankings?limit=50
 * (Also reachable via /api/commander/public/league-rankings)
 *
 * One ranking across every room: each player's finishing position in every
 * public league they play, scaled by field size, so a strong finish in a big
 * league counts for more than the same rank in a small one. Only leagues whose
 * owner left "Public Standings" on are counted, practice leagues never are,
 * and only players with a Smarter.Poker account are ranked (a name alone
 * cannot be matched safely between rooms). Names are shortened to first name
 * and last initial; no ids or earnings are returned.
 */
// Auth: PUBLIC - read-only cross-room league ranking (shortened names only).
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { parseLeagueConfig } from '../../../src/lib/commander/leagueConfig';
import { loadLeagueBoard } from '../../../src/lib/commander/leagueBoard';
import { PUBLIC_LEAGUE_STATUSES } from '../leagues/active';
import { shortName } from './league-standings';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/league-rankings');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Pure. leagues: [{ id, name }], rows: standings rows with league_id,
 * player_id, player_name, points, wins, events_played.
 * A finish is worth 100 x (field - rank + 1) / field, times a field-size
 * weight that grows slowly (sqrt of field / 10, capped at 2) so a 200-player
 * league counts more than a 6-player one without drowning everything else.
 */
export function crossRoomRankings(leagues, rows, { minEvents = 1 } = {}) {
  const byLeague = new Map();
  for (const r of rows || []) {
    if (!r.league_id || !(Number(r.events_played) >= minEvents)) continue;
    if (!byLeague.has(r.league_id)) byLeague.set(r.league_id, []);
    byLeague.get(r.league_id).push(r);
  }
  const names = new Map((leagues || []).map(l => [l.id, l.name]));
  const players = new Map();
  for (const [leagueId, list] of byLeague) {
    // A board's own rank (tiebreakers applied) wins; raw rows fall back to points.
    list.sort((a, b) => (Number.isFinite(Number(a.rank)) && Number.isFinite(Number(b.rank)))
      ? Number(a.rank) - Number(b.rank)
      : (Number(b.points) || 0) - (Number(a.points) || 0));
    const field = list.length;
    const weight = Math.min(2, Math.max(0.5, Math.sqrt(field / 10)));
    list.forEach((r, i) => {
      if (!r.player_id) return;
      const rank = i + 1;
      const score = (100 * (field - rank + 1) / field) * weight;
      const cur = players.get(r.player_id) || { player_id: r.player_id, name: r.player_name, rating: 0, leagues: 0, league_leads: 0, wins: 0, events: 0, best: null };
      cur.rating += score;
      cur.leagues += 1;
      cur.wins += Number(r.wins) || 0;
      cur.events += Number(r.events_played) || 0;
      if (rank === 1) cur.league_leads += 1;
      if (!cur.best || rank < cur.best.rank || (rank === cur.best.rank && field > cur.best.field)) cur.best = { rank, field, league: names.get(leagueId) || 'League' };
      if (!cur.name && r.player_name) cur.name = r.player_name;
      players.set(r.player_id, cur);
    });
  }
  return [...players.values()]
    .sort((a, b) => b.rating - a.rating || b.league_leads - a.league_leads || b.wins - a.wins)
    .map((p, i) => ({
      rank: i + 1,
      name: shortName(p.name),
      rating: Math.round(p.rating),
      leagues: p.leagues,
      league_leads: p.league_leads,
      wins: p.wins,
      events: p.events,
      best_finish: p.best,
    }));
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' } });
    }
    const sb = getSupabase();
    const { data: leagueRows, error } = await sb.from('commander_leagues')
      .select('id, name, status, scoring_system')
      .in('status', PUBLIC_LEAGUE_STATUSES)
      .limit(1000);
    if (error) throw error;
    const leagues = (leagueRows || []).filter(l => {
      const cfg = parseLeagueConfig(l.scoring_system);
      return cfg.public_standings && !cfg.practice;
    });
    // Each league's own ranked board: self-excluded, banned and moved players
    // are already off it, merges are applied and ties broken the league's
    // way. Raw standings rows would rank all of those.
    let rows = [];
    for (const lg of leagues.slice(0, 200)) {
      try {
        const board = await loadLeagueBoard(sb, lg.id, { sync: false, limit: 5000, includeIntegrity: false });
        if (!board || board.summary.exclusion_check_failed) continue;
        rows = rows.concat(board.standings.map(st => ({ ...st, league_id: lg.id })));
      } catch (boardErr) {
        console.error('[public/league-rankings] board read failed', lg.id, boardErr?.message || boardErr);
      }
    }
    const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 50));
    const ranked = crossRoomRankings(leagues, rows);
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
    return res.status(200).json({
      success: true,
      data: {
        leagues_counted: leagues.length,
        players_ranked: ranked.length,
        rankings: ranked.slice(0, limit),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Could Not Load League Rankings' } });
  }
}
