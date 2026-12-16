/**
 * Commander Live Games API - GET /api/commander/games/live [Public]
 * Get all currently running games
 * Reference: API_REFERENCE.md - Games section
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { isPublicVenueRow } from '../../../src/lib/commander/publicVisibility';

/** Live means now: nothing older than a day is shown to players as live. */
const LIVE_FRESH_MS = 24 * 60 * 60 * 1000;

const PUBLIC_GAME_COLUMNS = `
  id, venue_id, table_id, game_type, stakes, min_buyin, max_buyin,
  max_players, current_players, status, is_must_move, must_move_to,
  parent_game_id, started_at, closed_at, created_at,
  poker_venues!inner (
    id,
    name,
    city,
    state,
    is_active,
    is_suppressed,
    canonical_venue_id
  ),
  commander_tables!commander_games_table_id_fkey (
    id,
    table_number,
    table_name
  )
`;

function escapeIlike(value) {
  return String(value || '').replace(/[\\%_]/g, '\\$&');
}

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

// Auth: PUBLIC - read-only public live cash games directory (public venue columns only)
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
        .select(PUBLIC_GAME_COLUMNS)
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

      // Filter by game type (escape ILIKE wildcards so user input cannot turn equality into a wildcard scan)
      if (game_type) {
        query = query.ilike('game_type', escapeIlike(game_type));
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
      const listedGames = (data || []).filter((g) => (!g.poker_venues || isPublicVenueRow(g.poker_venues)));
      const matchedGames = normStakesFilter
        ? listedGames.filter(g => normalizeStakes(g.stakes) === normStakesFilter)
        : listedGames;

      // Batch waitlist counts in one paged query across all matched venues
      // (eliminates unauthenticated N+1 query amplification).
      const waitlistCounts = new Map();
      const uniqueVenueIds = [...new Set(matchedGames.map((g) => g.venue_id).filter((v) => v != null))];
      if (uniqueVenueIds.length > 0) {
        try {
          const { rows: wlRows } = await readAllPages(
            () => getSupabase()
              .from('commander_waitlist')
              .select('id, venue_id, game_type, stakes')
              .in('venue_id', uniqueVenueIds)
              .in('status', ['waiting', 'called'])
              .gte('created_at', new Date(Date.now() - LIVE_FRESH_MS).toISOString()),
            { maxRows: 50000 }
          );
          for (const w of wlRows) {
            const key = `${w.venue_id}::${String(w.game_type || '').toLowerCase()}::${normalizeStakes(w.stakes)}`;
            waitlistCounts.set(key, (waitlistCounts.get(key) || 0) + 1);
          }
        } catch (wlErr) {
          console.warn('Commander live games waitlist count warning:', wlErr?.message || wlErr);
        }
      }

      const games = matchedGames.map((game) => {
        const key = `${game.venue_id}::${String(game.game_type || '').toLowerCase()}::${normalizeStakes(game.stakes)}`;
        const count = waitlistCounts.get(key) || 0;
        // Defense in depth: never return internal dealer_staff_id even if mock/driver supplies it.
        const { dealer_staff_id: _dealerStaffId, ...publicGame } = game;
        return {
          ...publicGame,
          waitlist_count: count
        };
      });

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
