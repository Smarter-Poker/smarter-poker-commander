/**
 * Commander Live Games API - GET /api/commander/games/live [Public]
 * Get all currently running games
 * Reference: API_REFERENCE.md - Games section
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

/** Live means now: nothing older than a day is shown to players as live. */
const LIVE_FRESH_MS = 24 * 60 * 60 * 1000;

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('games/live');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

function normalizeStakes(stakes) {
    return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    try {
      const { venue_id, game_type, stakes, limit = 100 } = req.query;

      let query = getSupabase()
        .from('commander_games')
        .select(`
          *,
          poker_venues!inner (
            id,
            name,
            city,
            state,
            is_active
          ),
          commander_tables!commander_games_table_id_fkey (
            id,
            table_number,
            table_name
          )
        `)
        .in('status', ['waiting', 'running'])
        // Public feed (the main site's Live Games Now): listed rooms only, and only
        // games opened in the last day. 2026-12-07: a hidden internal test room
        // showed up publicly, and a game left open for months would have too.
        .eq('poker_venues.is_active', true)
        .gte('created_at', new Date(Date.now() - LIVE_FRESH_MS).toISOString())
        .order('created_at', { ascending: false })
        .limit(Math.min(parseInt(limit) || 50, 500));

      // Filter by venue
      if (venue_id) {
        query = query.eq('venue_id', venue_id);
      }

      // Filter by game type
      if (game_type) {
        // 2026-07-25 audit fix: commander_games.game_type is lowercase now - ilike (no wildcards) = case-insensitive equality
        query = query.ilike('game_type', game_type);
      }

      const { data, error } = await query;

      if (error) {
        console.warn('Commander live games query error:', error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Games' }
        });
      }

      const normStakesFilter = stakes ? normalizeStakes(stakes) : null;
      const matchedGames = normStakesFilter
        ? (data || []).filter(g => normalizeStakes(g.stakes) === normStakesFilter)
        : (data || []);

      // Get waitlist counts per game using normalized stakes ("$1/$3" == "1/3")
      const games = await Promise.all(matchedGames.map(async (game) => {
        const { data: wlRows, error: wlErr } = await getSupabase()
          .from('commander_waitlist')
          .select('id, stakes')
          .eq('venue_id', game.venue_id)
          .ilike('game_type', game.game_type || '')
          .in('status', ['waiting', 'called'])
          .gte('created_at', new Date(Date.now() - LIVE_FRESH_MS).toISOString());

        if (wlErr) {
          console.warn('Commander live games waitlist count warning:', wlErr?.message || wlErr);
        }
        const targetStakes = normalizeStakes(game.stakes);
        const count = (wlRows || []).filter(w => normalizeStakes(w.stakes) === targetStakes).length;

        // 2026-12-10 route audit (CMD-F): this route is public and sent
        // every column of the game, the staff row id of its dealer included.
        const { dealer_staff_id: _dealerStaffId, ...publicGame } = game;
        return {
          ...publicGame,
          waitlist_count: count
        };
      }));

      return res.status(200).json({
        success: true,
        data: { games }
      });
    } catch (error) {
      console.warn('Commander live games API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
