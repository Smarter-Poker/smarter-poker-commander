/**
 * Commander Must-Move API - POST/DELETE /api/commander/games/:id/must-move
 * Link or unlink must-move game relationships with strict venue scoping
 * POST: Set this game as a must-move that feeds into a parent/main game
 * DELETE: Remove the must-move link cleanly (re-stitching any downstream children)
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { verifyStaffSession } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/[id]/must-move');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normalizeStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

function isWrongVenue(staff, recordVenueId) {
  if (!staff || staff.venue_id === undefined || staff.venue_id === null) return true;
  if (recordVenueId === undefined || recordVenueId === null) return true;
  return String(staff.venue_id) !== String(recordVenueId);
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const { id } = req.query;

    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Game ID Required' }
      });
    }

    switch (req.method) {
      case 'POST':
        return handlePost(req, res, id);
      case 'DELETE':
        return handleDelete(req, res, id);
      default:
        return res.status(405).json({
          success: false,
          error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
        });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }
  }
}

async function handlePost(req, res, gameId) {
  try {
    const authResult = await verifyStaffSession(req);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message }
      });
    }

    const staff = authResult.staff;
    // 2026-12-10 route audit (CMD-F): this stopped at a staff session, while
    // opening, changing and closing a game need a supervisor role
    // (POST /api/games, PATCH and DELETE /api/games/[id]). The Must
    // Move page sends it.
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Changing Must-Move Links')) return;
    const { parent_game_id } = req.body || {};

    if (!parent_game_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Parent Game ID Is Required' }
      });
    }

    if (String(gameId) === String(parent_game_id)) {
      return res.status(400).json({
        success: false,
        error: { code: 'CIRCULAR_CHAIN', message: 'A Game Cannot Feed Into Itself' }
      });
    }

    // Verify feeder game exists and belongs to staff venue
    const { data: mustMoveGame, error: mmError } = await getSupabase()
      .from('commander_games')
      .select('id, venue_id, game_type, stakes, status, is_must_move, parent_game_id')
      .eq('id', gameId)
      .maybeSingle();

    if (mmError || !mustMoveGame) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Game Not Found' }
      });
    }

    // P0-28: Fail-closed venue ownership check
    if (isWrongVenue(staff, mustMoveGame.venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
      });
    }

    if (!['waiting', 'running'].includes(mustMoveGame.status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'GAME_CLOSED', message: 'Cannot Link Closed Games' }
      });
    }

    if (mustMoveGame.is_must_move && String(mustMoveGame.parent_game_id) === String(parent_game_id)) {
      return res.status(400).json({
        success: false,
        error: { code: 'ALREADY_LINKED', message: 'This Game Is Already Linked To That Table' }
      });
    }

    // Verify parent game exists, is compatible, and belongs to same venue
    const { data: mainGame, error: mainError } = await getSupabase()
      .from('commander_games')
      .select('id, venue_id, game_type, stakes, status, is_must_move, parent_game_id')
      .eq('id', parent_game_id)
      .maybeSingle();

    if (mainError || !mainGame) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Parent Game Not Found' }
      });
    }

    if (String(mainGame.venue_id) !== String(mustMoveGame.venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'INCOMPATIBLE', message: 'Games Must Be At The Same Venue' }
      });
    }

    // Normalized type + stakes comparison (fixes "$1/$3" vs "1/3")
    const sameType = String(mainGame.game_type || '').toLowerCase() === String(mustMoveGame.game_type || '').toLowerCase();
    const sameStakes = normalizeStakes(mainGame.stakes) === normalizeStakes(mustMoveGame.stakes);
    if (!sameType || !sameStakes) {
      return res.status(400).json({
        success: false,
        error: { code: 'INCOMPATIBLE', message: 'Games Must Have Same Type And Stakes' }
      });
    }

    if (!['waiting', 'running'].includes(mainGame.status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'GAME_CLOSED', message: 'Parent Game Is Not Active' }
      });
    }

    // Cycle check for multi-hop chains (e.g., T7 -> T4 -> T1)
    if (mainGame.is_must_move && mainGame.parent_game_id) {
      const visited = new Set([String(gameId), String(parent_game_id)]);
      let currentId = mainGame.parent_game_id;
      let depth = 0;
      while (currentId && depth < 20) {
        if (visited.has(String(currentId))) {
          return res.status(400).json({
            success: false,
            error: { code: 'CIRCULAR_CHAIN', message: 'This Would Create A Circular Must-Move Chain' }
          });
        }
        visited.add(String(currentId));
        const { data: nextGame, error: nextGameErr } = await getSupabase()
          .from('commander_games')
          .select('parent_game_id')
          .eq('id', currentId)
          .maybeSingle();
        if (nextGameErr) throw nextGameErr;
        currentId = nextGame?.parent_game_id || null;
        depth++;
      }
    }

    // Link feeder -> parent
    const { data: updated, error: updateError } = await getSupabase()
      .from('commander_games')
      .update({
        is_must_move: true,
        parent_game_id: parent_game_id
      })
      .eq('id', gameId)
      .select()
      .maybeSingle();

    if (updateError) {
      console.warn('Must-move link error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Link Games' }
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        game: updated,
        message: 'Game Set As Must-Move Successfully'
      }
    });
  } catch (error) {
    console.warn('Must-move POST error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handleDelete(req, res, gameId) {
  try {
    const authResult = await verifyStaffSession(req);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message }
      });
    }

    const staff = authResult.staff;
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Changing Must-Move Links')) return;

    // Verify game exists and fetch venue_id for ownership verification
    const { data: game, error: fetchError } = await getSupabase()
      .from('commander_games')
      .select('id, venue_id, is_must_move, parent_game_id')
      .eq('id', gameId)
      .maybeSingle();

    if (fetchError || !game) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Game Not Found' }
      });
    }

    // P0-28: Fail-closed venue ownership check
    if (isWrongVenue(staff, game.venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
      });
    }

    if (!game.is_must_move && !game.parent_game_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'NOT_LINKED', message: 'Game Is Not A Must-Move Game' }
      });
    }

    // Remove the must-move link
    const { data: updated, error: updateError } = await getSupabase()
      .from('commander_games')
      .update({
        is_must_move: false,
        parent_game_id: null
      })
      .eq('id', gameId)
      .select()
      .maybeSingle();

    if (updateError) {
      console.warn('Must-move unlink error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Unlink Games' }
      });
    }

    // Re-stitch any downstream child games that pointed to this unlinked table
    try {
      const { data: children, error: childrenErr } = await getSupabase()
        .from('commander_games')
        .select('id')
        .eq('venue_id', game.venue_id)
        .eq('parent_game_id', gameId)
        .in('status', ['waiting', 'running']);
      if (childrenErr) console.error('[games/must-move] child games lookup failed:', childrenErr.message || childrenErr);

      if (children && children.length > 0) {
        const nextParent = game.parent_game_id || null;
        noteWrite(await getSupabase()
          .from('commander_games')
          .update({
            is_must_move: !!nextParent,
            parent_game_id: nextParent
          })
          .in('id', children.map(c => c.id)), 'games/[id]/must-move:commander_games.update');
      }
    } catch { /* child re-stitch non-blocking */ }

    return res.status(200).json({
      success: true,
      data: {
        game: updated,
        message: 'Must-Move Link Removed Successfully'
      }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Must-move DELETE error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}
