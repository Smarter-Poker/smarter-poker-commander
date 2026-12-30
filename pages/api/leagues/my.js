import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { loadLeagueBoard } from '../../../src/lib/commander/leagueBoard';
import { PUBLIC_LEAGUE_STATUSES, isPublicLeague } from './active';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('leagues/my');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    try {
    const _u = await guardUser(req, res); if (!_u) return;
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    const { data: standings, error } = await getSupabase()
      .from('commander_league_standings')
      .select('league_id, player_key, player_name, points, events_played, wins, cashes, earnings, knockouts, final_tables, best_finish, updated_at, commander_leagues!inner(id, name, venue_id, venues, season, status, scoring_system)').neq('commander_unlisted', true)
      .eq('player_id', _u.id)
      .in('commander_leagues.status', PUBLIC_LEAGUE_STATUSES)
      .order('updated_at', { ascending: false })
      .limit(100);

    if (error) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });

    // Rank, qualified and clinched are worked out on the board, not stored,
    // so they are read from each league's ranked board here.
    const rows = (standings || []).filter(r => isPublicLeague(r.commander_leagues)).slice(0, 20);
    const out = [];
    for (const r of rows) {
      let mine = null;
      let total = null;
      try {
        const board = await loadLeagueBoard(getSupabase(), r.commander_leagues.id, { sync: false, limit: 5000, includeIntegrity: false });
        mine = board?.standings.find(s => s.player_key === r.player_key) || null;
        total = board?.summary.total_players ?? null;
      } catch (boardErr) {
        console.error('[leagues/my] board read failed', boardErr?.message || boardErr);
      }
      const { scoring_system: _s, venues: _v, ...league } = r.commander_leagues;
      out.push({
        ...r,
        commander_leagues: league,
        rank: mine?.rank ?? null,
        qualified: Boolean(mine?.qualified),
        clinched: Boolean(mine?.clinched),
        total_players: total,
      });
    }
    return res.json({ success: true, data: { leagues: out } });
    } catch (err) {
      console.warn('[pages/api/commander/leagues/my.js]', err);
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
