/**
 * Commander Game API - GET/PATCH/DELETE /api/commander/games/:id
 * Get, update, or close a game with strict multi-tenant venue ownership enforcement.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, verifyStaffSession } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_STATUSES = ['waiting', 'running', 'breaking', 'closed'];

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

    if (staff.venue_id != null && String(staff.venue_id) !== String(game.venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Not Authorized For This Venue' },
      });
    }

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

    if (authResult.staff?.venue_id != null && String(authResult.staff.venue_id) !== String(existingGame.venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Not Authorized For This Venue' },
      });
    }

    if (existingGame.status === 'closed') {
      return res.status(400).json({
        success: false,
        error: { code: 'GAME_CLOSED', message: 'Cannot Update A Closed Game' },
      });
    }

    const updates = {};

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
        updates.started_at = new Date().toISOString();
      }

      if (status === 'closed') {
        updates.closed_at = new Date().toISOString();
      }
    }

    if (current_players !== undefined) {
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
      .select()
      .maybeSingle();

    if (updateError) {
      console.warn('Commander game PATCH error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Game' },
      });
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

    const { data: game, error: fetchError } = await getSupabase()
      .from('commander_games')
      .select('id, venue_id, status, table_id')
      .eq('id', gameId)
      .maybeSingle();

    if (fetchError || !game) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Game Not Found' },
      });
    }

    if (authResult.staff?.venue_id != null && String(authResult.staff.venue_id) !== String(game.venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Not Authorized For This Venue' },
      });
    }

    const { error: updateError } = await getSupabase()
      .from('commander_games')
      .update({
        status: 'closed',
        closed_at: new Date().toISOString(),
      })
      .eq('id', gameId)
      .eq('venue_id', game.venue_id);

    if (updateError) {
      console.warn('Commander game DELETE error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Close Game' },
      });
    }

    if (game.table_id) {
      await getSupabase()
        .from('commander_tables')
        .update({
          status: 'available',
          current_game_id: null,
          mode: 'inactive',
          table_purpose: null,
          game_type: null,
          stakes: null,
        })
        .eq('id', game.table_id)
        .eq('venue_id', game.venue_id);
    }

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
