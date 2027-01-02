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
import { FLOOR_ERROR_TEXT } from '../../../src/lib/commander/floorErrorMessage';
import { broadcastDealerRotationSync } from '../../../src/lib/commander/dealerRotationSync';
import { logAction } from '../../../src/lib/commander/audit';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../src/lib/commander/serviceRequestReroute';
import {
  JAQK_SANDBOX_DRY_RUN_MESSAGE,
  isClubJaqkProtectedDemoMutation,
} from '../../../src/lib/commander/clubJaqkDemo24x7';

async function shouldSimulateJaqkCashGameClose(supabase, venueId) {
  const { data: runningRows, error: countErr } = await supabase
    .from('commander_games')
    .select('id')
    .eq('venue_id', venueId)
    .in('status', ['running', 'waiting', 'breaking'])
    .limit(20);
  if (countErr) {
    console.warn('[games/id] demo running cash games check warning:', countErr.message || countErr);
    return true;
  }
  return (Array.isArray(runningRows) ? runningRows.length : 0) <= 6;
}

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
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveSafeAuditActor(supabase, staff) {
  let staffId = null;
  let userId = staff?.user_id || staff?.linked_user_id || null;
  const candidateId = staff?.id ? String(staff.id).trim() : '';
  const isPath2Owner = staff?.role === 'owner' && candidateId && String(staff?.user_id || '') === candidateId;
  if (candidateId && UUID_RE.test(candidateId) && !isPath2Owner) {
    const { data: row, error } = await supabase
      .from('commander_staff')
      .select('id')
      .eq('id', candidateId)
      .maybeSingle();
    if (!error && row?.id) {
      staffId = row.id;
    } else if (!userId) {
      userId = candidateId;
    }
  } else if (candidateId && !userId) {
    userId = candidateId;
  }
  return { staffId, userId };
}

async function closeCashGame(res, game, options = {}) {
  const { data, error } = await getSupabase().rpc('commander_floor_close_cash', {
    p_venue: game.venue_id,
    p_game: game.id,
    p_settings: options,
  });
  if (error || !data) {
    const status = error?.code === 'P0409' ? 409 : error?.code === 'P0404' ? 404 : 500;
    return res.status(status).json({
      success: false,
      error: {
        code: status === 409 ? 'CLOSE_CONFLICT' : status === 404 ? 'NOT_FOUND' : 'DATABASE_ERROR',
        message: status < 500 ? (FLOOR_ERROR_TEXT[error.message] || error.message) : 'Failed To Close Game',
      },
    });
  }
  let resolvedTableNumber = Number(game?.table_number || data?.table_number) || null;
  if (!resolvedTableNumber && game?.table_id) {
    try {
      const { data: tblRow, error: tblErr } = await getSupabase()
        .from('commander_tables')
        .select('table_number')
        .eq('id', game.table_id)
        .maybeSingle();
      if (!tblErr && Number(tblRow?.table_number) > 0) {
        resolvedTableNumber = Number(tblRow.table_number);
      }
    } catch { /* non-fatal table lookup */ }
  }
  if (resolvedTableNumber) {
    await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
      venueId: game.venue_id,
      moves: [{
        fromTableNumber: resolvedTableNumber,
        fromSeatNumber: null,
        toTableNumber: null,
        toSeatNumber: null,
      }],
      reason: 'floor_close_cash_game',
    });
  }
  await broadcastDealerRotationSync({ venueId: game.venue_id, reason: 'game_closed' });
  return res.status(200).json({ success: true, data: { game: data, message: 'Game Closed Successfully' } });
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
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

    if (
      (status === 'closed' || status === 'breaking')
      && existingGame.status !== 'closed'
      && isClubJaqkProtectedDemoMutation(req, authResult.staff, existingGame.venue_id)
      && (await shouldSimulateJaqkCashGameClose(getSupabase(), existingGame.venue_id))
    ) {
      return res.status(200).json({
        success: true,
        data: {
          dry_run: true,
          demo_protected: true,
          game: { ...existingGame, status },
          message: JAQK_SANDBOX_DRY_RUN_MESSAGE,
        },
      });
    }

    if (status === 'closed') {
      const actor = await resolveSafeAuditActor(getSupabase(), authResult.staff);
      const closedRes = await closeCashGame(res, existingGame, settings === undefined ? {} : { settings });
      try {
        await logAction(
          { action: 'game_close', category: 'game' },
          {
            venueId: existingGame.venue_id,
            staffId: actor.staffId,
            userId: actor.userId,
            targetId: String(gameId),
            targetType: 'commander_games',
            req,
          }
        );
      } catch { /* non-fatal audit */ }
      return closedRes;
    }

    if (existingGame.status === 'closed') {
      return res.status(400).json({
        success: false,
        error: { code: 'GAME_CLOSED', message: 'Cannot Update A Closed Game' },
      });
    }

    const updates = {};
    const updatedAtIso = new Date().toISOString();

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
        updates.started_at = updatedAtIso;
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

    if (!game) {
      return res.status(409).json({
        success: false,
        error: { code: 'GAME_CHANGED', message: 'Game Changed. Refresh And Try Again.' },
      });
    }

    try {
      const actor = await resolveSafeAuditActor(getSupabase(), authResult.staff);
      await logAction(
        { action: 'game_update', category: 'game' },
        {
          venueId: existingGame.venue_id,
          staffId: actor.staffId,
          userId: actor.userId,
          targetId: String(gameId),
          targetType: 'commander_games',
          changes: updates,
          req,
        }
      );
    } catch { /* non-fatal audit */ }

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
      .select('id, venue_id, status, table_id')
      .eq('id', gameId)
      .maybeSingle();

    if (fetchError || !game) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Game Not Found' },
      });
    }

    if (denyCrossVenue(res, authResult.staff, game, 'Game')) return;

    if (
      game.status !== 'closed'
      && isClubJaqkProtectedDemoMutation(req, authResult.staff, game.venue_id)
      && (await shouldSimulateJaqkCashGameClose(getSupabase(), game.venue_id))
    ) {
      return res.status(200).json({
        success: true,
        data: {
          dry_run: true,
          demo_protected: true,
          game: { ...game, status: 'closed' },
          message: JAQK_SANDBOX_DRY_RUN_MESSAGE,
        },
      });
    }

    const actor = await resolveSafeAuditActor(getSupabase(), authResult.staff);
    const closedRes = await closeCashGame(res, game);
    try {
      await logAction(
        { action: 'game_close', category: 'game' },
        {
          venueId: game.venue_id,
          staffId: actor.staffId,
          userId: actor.userId,
          targetId: String(gameId),
          targetType: 'commander_games',
          req,
        }
      );
    } catch { /* non-fatal audit */ }
    return closedRes;
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander game DELETE error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
