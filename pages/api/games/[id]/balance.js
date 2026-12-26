/**
 * Table Balance API - POST /api/commander/games/[id]/balance
 * Suggests player moves to balance tables for a game type/stakes.
 * Uses guardStaff so both PIN terminals and owner sessions work with venue isolation.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/[id]/balance');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normalizeStakesKey(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    // Authenticate BEFORE probing database records (supports both PIN & owner staff sessions)
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (staff.venue_id == null || String(staff.venue_id).trim() === '') {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Venue Context Is Required To Balance Tables' },
      });
    }
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Balancing Tables')) return;

    const { id: gameId } = req.query;

    if (!gameId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Game ID Required' },
      });
    }

    try {
      const { data: refGame, error: gameError } = await getSupabase()
        .from('commander_games')
        .select('id, venue_id, game_type, stakes, player_count:current_players, max_players, table_id')
        .eq('id', gameId)
        .maybeSingle();

      if (gameError || !refGame) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Game Not Found' },
        });
      }

      // Enforce fail-closed multi-tenant venue ownership (reject null venue_id on either side)
      if (refGame.venue_id == null || String(refGame.venue_id).trim() === '' || denyCrossVenue(res, staff, refGame, 'Game')) {
        if (!res.headersSent) {
          return res.status(403).json({
            success: false,
            error: { code: 'FORBIDDEN', message: 'Not Authorized For This Venue' },
          });
        }
        return;
      }

      // Fetch all running games of the same type at this venue, then match normalized stakes
      const { data: candidateGames, error: gamesError } = await getSupabase()
        .from('commander_games')
        .select('id, table_id, game_type, stakes, player_count:current_players, max_players, status')
        .eq('venue_id', refGame.venue_id)
        .ilike('game_type', refGame.game_type || '')
        .eq('status', 'running');

      if (gamesError) throw gamesError;

      const refStakesKey = normalizeStakesKey(refGame.stakes);
      const games = (candidateGames || []).filter(g => normalizeStakesKey(g.stakes) === refStakesKey);

      if (games.length < 2) {
        return res.status(200).json({
          success: true,
          data: {
            balanced: true,
            message: 'Only One Table Running - No Balancing Needed',
            suggestions: [],
          },
        });
      }

      const totalPlayers = games.reduce((sum, g) => sum + (g.player_count || 0), 0);
      const tableCount = games.length;
      const idealPerTable = Math.round(totalPlayers / tableCount);

      const sorted = [...games].sort((a, b) => (b.player_count || 0) - (a.player_count || 0));

      const suggestions = [];
      const overloaded = sorted.filter(g => (g.player_count || 0) > idealPerTable);
      const underloaded = sorted.filter(g => (g.player_count || 0) < idealPerTable);

      for (const over of overloaded) {
        for (const under of underloaded) {
          const overCount = over.player_count || 0;
          const underCount = under.player_count || 0;
          const diff = overCount - underCount;

          if (diff > 1) {
            const moveCount = Math.floor(diff / 2);
            suggestions.push({
              from_game_id: over.id,
              from_table_id: over.table_id,
              from_player_count: overCount,
              to_game_id: under.id,
              to_table_id: under.table_id,
              to_player_count: underCount,
              move_count: moveCount,
              reason: `Move ${moveCount} Player${moveCount > 1 ? 's' : ''} To Balance Tables (${overCount} -> ${overCount - moveCount}, ${underCount} -> ${underCount + moveCount})`,
            });
          }
        }
      }

      const maxDiff = (sorted[0]?.player_count || 0) - (sorted[sorted.length - 1]?.player_count || 0);

      return res.status(200).json({
        success: true,
        data: {
          balanced: maxDiff <= 1,
          totalPlayers,
          tableCount,
          idealPerTable,
          maxImbalance: maxDiff,
          tables: games.map(g => ({
            game_id: g.id,
            table_id: g.table_id,
            player_count: g.player_count,
            max_players: g.max_players,
            deviation: (g.player_count || 0) - idealPerTable,
          })),
          suggestions,
        },
      });
    } catch (error) {
      console.warn('Table balance error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Calculate Table Balance' },
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
