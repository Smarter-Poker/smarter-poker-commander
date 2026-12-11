/**
 * Commander Game API - GET/PATCH/DELETE /api/commander/games/:id
 * Get, update, or close a game with strict multi-tenant venue ownership enforcement.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, verifyStaffSession } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/[id]');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_STATUSES = ['waiting', 'running', 'breaking', 'closed'];

/**
 * Synchronously tear down all seat, table-seat, session, and table state when a cash game closes.
 * Eliminates 4-table split-brain (commander_seats / commander_table_seats / commander_table_sessions / commander_tables).
 */
async function teardownClosedGame(game, closedAtIso) {
  const { error: seatsErr } = await getSupabase()
    .from('commander_seats')
    .update({
      status: 'empty',
      player_id: null,
      player_name: null,
      buyin_amount: null,
      seated_at: null,
    })
    .eq('game_id', game.id);
  if (seatsErr) throw seatsErr;

  if (!game.table_id) return;
  const { error } = await getSupabase().rpc('commander_clear_owned_cash_table', {
    p_venue_id: game.venue_id, p_table_id: game.table_id, p_game_id: game.id, p_closed_at: closedAtIso
  });
  if (error) throw error;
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
        error: { code: 'VALIDATION_ERROR', message: 'Game ID Required' },
      });
    }

    switch (req.method) {
      case 'GET':
        return handleGet(req, res, id);
      case 'PATCH':
        return handlePatch(req, res, id);
      case 'DELETE':
        return handleDelete(req, res, id);
      default:
        return res.status(405).json({
          success: false,
          error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
        });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, gameId) {
  try {
    const staff = await guardStaff(req, res);
    if (!staff) return;

    const { data: game, error } = await getSupabase()
      .from('commander_games')
      .select(`
        *,
        poker_venues (
          id,
          name,
          city,
          state
        ),
        commander_tables!commander_games_table_id_fkey (
          id,
          table_number,
          table_name,
          max_seats
        ),
        commander_seats (
          id,
          seat_number,
          player_id,
          player_name,
          status,
          seated_at
        )
      `)
      .eq('id', gameId)
      .maybeSingle();

    if (error || !game) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Game Not Found' },
      });
    }

    if (denyCrossVenue(res, staff, game, 'Game')) return;

    return res.status(200).json({
      success: true,
      data: { game },
    });
  } catch (error) {
    console.warn('Commander game GET error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}

async function handlePatch(req, res, gameId) {
  try {
    const authResult = await verifyStaffSession(req);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message },
      });
    }
    if (denyUnlessRole(res, authResult.staff, SUPERVISOR_ROLES, 'Changing A Game')) return;

    const { status, current_players, settings } = req.body || {};

    const { data: existingGame, error: fetchError } = await getSupabase()
      .from('commander_games')
      .select('id, venue_id, status, table_id')
      .eq('id', gameId)
      .maybeSingle();

    if (fetchError || !existingGame) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Game Not Found' },
      });
    }

    if (denyCrossVenue(res, authResult.staff, existingGame, 'Game')) return;

    if (existingGame.status === 'closed') {
      return res.status(400).json({
        success: false,
        error: { code: 'GAME_CLOSED', message: 'Cannot Update A Closed Game' },
      });
    }

    const updates = {};
    const closedAtIso = new Date().toISOString();

    if (status !== undefined) {
      if (!VALID_STATUSES.includes(status)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: `Invalid Status. Must Be One Of: ${VALID_STATUSES.join(', ')}`,
          },
        });
      }
      updates.status = status;

      if (status === 'running' && existingGame.status === 'waiting') {
        updates.started_at = closedAtIso;
      }

      if (status === 'closed') {
        updates.closed_at = closedAtIso;
        updates.current_players = 0;
      }
    }

    if (current_players !== undefined && status !== 'closed') {
      updates.current_players = current_players;
    }

    if (settings !== undefined) {
      updates.settings = settings;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Valid Fields To Update' },
      });
    }

    const { data: game, error: updateError } = await getSupabase()
      .from('commander_games')
      .update(updates)
      .eq('id', gameId)
      .eq('venue_id', existingGame.venue_id)
      .neq('status', 'closed')
      .select()
      .maybeSingle();

    if (updateError) {
      console.warn('Commander game PATCH error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Game' },
      });
    }

    if (!game) return res.status(409).json({
      success: false, error: { code: 'GAME_CHANGED', message: 'Game Changed. Refresh And Try Again.' },
    });

    if (status === 'closed') {
      await teardownClosedGame(existingGame, closedAtIso);
    }

    return res.status(200).json({
      success: true,
      data: { game },
    });
  } catch (error) {
    console.warn('Commander game PATCH error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}

async function handleDelete(req, res, gameId) {
  try {
    const authResult = await verifyStaffSession(req);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message },
      });
    }
    if (denyUnlessRole(res, authResult.staff, SUPERVISOR_ROLES, 'Closing A Game')) return;

    const { data: game, error: fetchError } = await getSupabase()
      .from('commander_games')
      .select('id, venue_id, status, table_id, closed_at')
      .eq('id', gameId)
      .maybeSingle();

    if (fetchError || !game) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Game Not Found' },
      });
    }

    if (denyCrossVenue(res, authResult.staff, game, 'Game')) return;

    let closedAtIso = game.status === 'closed' ? game.closed_at : null;
    if (!closedAtIso) {
      const now = new Date().toISOString();
      let close = getSupabase().from('commander_games')
        .update({ status: 'closed', closed_at: now, current_players: 0 })
        .eq('id', gameId)
        .eq('venue_id', game.venue_id);
      close = game.status === 'closed' ? close.is('closed_at', null) : close.neq('status', 'closed');
      const { data: closed, error: updateError } = await close.select('closed_at').maybeSingle();

      if (updateError) {
        console.warn('Commander game DELETE error:', updateError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Close Game' },
        });
      }
      closedAtIso = closed?.closed_at;
      if (!closedAtIso) {
        const { data: winner, error: winnerError } = await getSupabase().from('commander_games')
          .select('closed_at').eq('id', gameId).eq('venue_id', game.venue_id).eq('status', 'closed').maybeSingle();
        if (winnerError || !winner?.closed_at) throw winnerError || new Error('Could Not Confirm Game Close');
        closedAtIso = winner.closed_at;
      }
    }

    await teardownClosedGame(game, closedAtIso);

    return res.status(200).json({
      success: true,
      data: { message: 'Game Closed Successfully' },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander game DELETE error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
