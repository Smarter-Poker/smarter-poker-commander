/**
 * Commander Table API - GET/PATCH/DELETE /api/commander/tables/:id
 * Get, update, or delete a table
 * Reference: Phase 2 - Table CRUD
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyStaffSession } from '../../../src/lib/commander/auth';
import { isSameVenue } from '../../../src/lib/commander/venueScope';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyUnlessPermission } from '../../../src/lib/commander/roleGuard';
import { LIVE_SEAT_STATUSES } from '../../../src/lib/commander/tournamentSeating';
import { isTournamentTableRow } from '../../../src/lib/commander/tableTabletAuth';
import { carryBreakTableMark } from '../../../src/lib/commander/dealerBreakTable';
import {
  JAQK_SANDBOX_DRY_RUN_MESSAGE,
  isClubJaqkProtectedDemoMutation,
} from '../../../src/lib/commander/clubJaqkDemo24x7';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tables/[id]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const VALID_STATUSES = ['available', 'in_use', 'reserved', 'maintenance'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveSafeTableAuditActor(supabase, staff) {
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
        error: { code: 'VALIDATION_ERROR', message: 'Table ID Required' }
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
          error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
        });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, tableId) {
  try {
    // Verify staff authentication
    const authResult = await verifyStaffSession(req);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message }
      });
    }

    const { data: table, error } = await getSupabase()
      .from('commander_tables')
      .select(`
        *,
        commander_games!commander_games_table_id_fkey (
          id,
          game_type,
          stakes,
          status,
          current_players,
          max_players,
          started_at,
          commander_seats (
            id,
            seat_number,
            player_name,
            status,
            seated_at
          )
        )
      `)
      .eq('id', tableId)
      .maybeSingle();

    if (error || !table) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Table Not Found' }
      });
    }

    if (!isSameVenue(authResult.staff, table)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
      });
    }

    // Attach occupied commander_table_seats rows for parity with GET /api/tables
    let seats = [];
    try {
      const { data: tableSeats, error: tableSeatsErr } = await getSupabase()
        .from('commander_table_seats')
        .select('table_number, seat_number, status, player_name, member_id, seated_at')
        .eq('venue_id', table.venue_id)
        .eq('table_number', table.table_number)
        .eq('status', 'occupied')
        .limit(50);
      if (tableSeatsErr) console.error('[tables/id] tableSeats lookup failed:', tableSeatsErr.message || tableSeatsErr);
      if (Array.isArray(tableSeats)) seats = tableSeats;
    } catch { /* non-critical */ }

    return res.status(200).json({
      success: true,
      data: { table: { ...table, seats } }
    });
  } catch (error) {
    console.warn('Commander table GET error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handlePatch(req, res, tableId) {
  try {
    // Verify staff authentication
    const authResult = await verifyStaffSession(req);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message }
      });
    }

    // 2026-12-10 route audit (CMD-D): changing a table answered any staff
    // session, so a dealer, cashier, brush or security session could rename a
    // table, change its game, stakes and seat count, or mark a table in use as
    // available. Every screen that sends this (Tables, Floor, Open Game and a
    // single table's screen) is a Manage Games page (owner, manager, dual rate
    // and floor by default), the rule DELETE and the floor layout already use.
    if (denyUnlessPermission(res, authResult.staff, 'manage_games', 'Changing A Table')) return;

    const { table_name, max_seats, status, features, position_x, position_y, rotation, game_type, stakes, table_purpose, mode } = req.body || {};

    // Verify table exists
    const { data: existing, error: fetchError } = await getSupabase()
      .from('commander_tables')
      .select('id, status, current_game_id, venue_id, table_number, features')
      .eq('id', tableId)
      .maybeSingle();

    if (fetchError || !existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Table Not Found' }
      });
    }

    if (!isSameVenue(authResult.staff, existing)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
      });
    }

    const updates = {};

    if (table_name !== undefined) updates.table_name = table_name;
    if (max_seats !== undefined) {
      const parsedMaxSeats = typeof max_seats === 'number' || (typeof max_seats === 'string' && /^\d+$/.test(max_seats.trim()))
        ? Number(max_seats)
        : NaN;
      if (!Number.isInteger(parsedMaxSeats) || parsedMaxSeats < 2 || parsedMaxSeats > 10) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Max Seats Must Be An Integer Between 2 And 10' }
        });
      }
      updates.max_seats = parsedMaxSeats;
    }
    // A screen saving its own copy of `features` keeps the break table mark.
    if (features !== undefined) updates.features = carryBreakTableMark(features, existing.features);
    if (position_x !== undefined) updates.position_x = position_x;
    if (position_y !== undefined) updates.position_y = position_y;
    if (rotation !== undefined) updates.rotation = rotation;
    if (game_type !== undefined) updates.game_type = game_type;
    if (stakes !== undefined) updates.stakes = stakes;
    if (table_purpose !== undefined) updates.table_purpose = table_purpose;
    if (mode !== undefined) updates.mode = mode;
    // Bidirectional sync: table_purpose <-> mode
    // If table_purpose is set but mode is not, derive mode from table_purpose
    if (table_purpose !== undefined && mode === undefined) {
      updates.mode = table_purpose === 'tournament' ? 'tournament' : 'cash';
    }
    // If mode is set but table_purpose is not, derive table_purpose from mode
    if (mode !== undefined && table_purpose === undefined) {
      updates.table_purpose = mode === 'tournament' ? 'tournament' : mode === 'cash' ? 'cash_game' : null;
    }

    // ═══════════════════════════════════════════════════════════════════
    // CRITICAL RULE: A tournament can NEVER be a cash game, and a cash
    // game can NEVER be a tournament. Block mode changes when an active
    // game of the opposite type exists on this table.
    // ═══════════════════════════════════════════════════════════════════
    const newMode = updates.mode || updates.table_purpose;
    if (newMode) {
      // Fetch the table's current mode, tournament_id, and check for active games
      const { data: tableWithGames, error: modeCheckErr } = await getSupabase()
        .from('commander_tables')
        .select(`
          mode, table_purpose, tournament_id,
          commander_games!commander_games_table_id_fkey (id, status, game_type, stakes)
        `)
        .eq('id', tableId)
        .maybeSingle();
      if (modeCheckErr) {
        console.error('[tables/id] mode conflict check failed:', modeCheckErr.message || modeCheckErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Active Games On Table' }
        });
      }

      if (tableWithGames) {
        const wasTournament = isTournamentTableRow(tableWithGames);
        const activeGames = (tableWithGames.commander_games || []).filter(
          g => ['running', 'waiting', 'breaking'].includes(g.status)
        );

        // Switching from cash -> tournament while cash game is active
        if (!wasTournament && newMode === 'tournament' && activeGames.length > 0) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'MODE_CONFLICT',
              message: `Cannot Switch To Tournament Mode, Table Has ${activeGames.length} Active Cash Game(s). Close All Games First.`
            }
          });
        }

        // Switching AWAY from tournament while live tournament players are seated here
        if (wasTournament && newMode !== 'tournament') {
          if (tableWithGames.tournament_id) {
            const { data: liveEntries, error: liveErr } = await getSupabase()
              .from('commander_tournament_entries')
              .select('id, player_name')
              .eq('tournament_id', tableWithGames.tournament_id)
              .eq('table_number', existing.table_number)
              .in('status', LIVE_SEAT_STATUSES)
              .limit(1);
            if (liveErr) {
              console.error('[tables/id] live tournament entry check failed:', liveErr.message || liveErr);
              return res.status(500).json({
                success: false,
                error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Tournament Players On Table' }
              });
            }
            if (liveEntries?.length > 0) {
              return res.status(409).json({
                success: false,
                error: {
                  code: 'MODE_CONFLICT',
                  message: 'Cannot Switch Table Out Of Tournament Mode While Live Tournament Players Are Seated Here. Move Or Break The Table First.'
                }
              });
            }
          }

          if (activeGames.length > 0) {
            return res.status(400).json({
              success: false,
              error: {
                code: 'MODE_CONFLICT',
                message: `Cannot Switch To Cash Mode, Table Has ${activeGames.length} Active Tournament Game(s). Close All Games First.`
              }
            });
          }
        }
      }
    }

    if (status !== undefined) {
      if (!VALID_STATUSES.includes(status)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: `Invalid Status. Must Be: ${VALID_STATUSES.join(', ')}` }
        });
      }
      if (
        (status === 'available' || status === 'maintenance')
        && Number(existing.table_number) <= 20
        && (existing.status === 'in_use' || Boolean(existing.current_game_id))
        && isClubJaqkProtectedDemoMutation(req, authResult.staff, existing.venue_id)
      ) {
        return res.status(200).json({
          success: true,
          data: {
            dry_run: true,
            demo_protected: true,
            table: { ...existing, status },
            message: JAQK_SANDBOX_DRY_RUN_MESSAGE,
          },
        });
      }
      // Can't change to available if game is running
      if (status === 'available' && existing.current_game_id) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Cannot Set To Available While Game Is Running' }
        });
      }
      updates.status = status;
    }

    if (Object.keys(updates || {}).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Valid Fields To Update' }
      });
    }

    const { data: table, error: updateError } = await getSupabase()
      .from('commander_tables')
      .update(updates)
      .eq('id', tableId)
      .eq('venue_id', existing.venue_id)
      .select()
      .maybeSingle();

    if (updateError) {
      console.warn('Commander table PATCH error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Table' }
      });
    }

    // Audit log (M-16: safe Path-2 owner staff_id FK handling)
    if (authResult.staff) {
      const actor = await resolveSafeTableAuditActor(getSupabase(), authResult.staff);
      await logAction(AuditActions.TABLE_UPDATE, {
        venueId: table.venue_id || authResult.staff.venue_id,
        staffId: actor.staffId,
        userId: actor.userId,
        targetId: tableId,
        targetType: 'commander_tables',
        targetName: updates.table_name || `Table ${table.table_number || tableId}`,
        changes: updates,
        req
      });
    }

    return res.status(200).json({
      success: true,
      data: { table }
    });
  } catch (error) {
    console.warn('Commander table PATCH error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handleDelete(req, res, tableId) {
  try {
    // Verify staff authentication
    const authResult = await verifyStaffSession(req);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message }
      });
    }

    // 2026-12-10 route audit (CMD-B): deleting a table answered any staff
    // session. Only the Tables page deletes one, and it is a Manage Games page
    // (owner, manager, dual rate, floor by default).
    if (denyUnlessPermission(res, authResult.staff, 'manage_games', 'Deleting A Table')) return;

    // Verify table exists and is not in use
    const { data: table, error: fetchError } = await getSupabase()
      .from('commander_tables')
      .select('id, status, current_game_id, table_number, venue_id')
      .eq('id', tableId)
      .maybeSingle();

    if (fetchError || !table) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Table Not Found' }
      });
    }

    if (!isSameVenue(authResult.staff, table)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
      });
    }

    if (
      isClubJaqkProtectedDemoMutation(req, authResult.staff, table.venue_id)
      && Number(table.table_number) <= 20
    ) {
      return res.status(403).json({
        success: false,
        demo_protected: true,
        error: 'Canonical Club JAQK Floor Tables Cannot Be Deleted In Shared 24/7 Demo Mode.',
      });
    }

    if (table.current_game_id || table.status === 'in_use') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Cannot Delete Table While Game Is Running' }
      });
    }

    const { error: deleteError } = await getSupabase()
      .from('commander_tables')
      .delete()
      .eq('id', tableId)
      .eq('venue_id', table.venue_id);

    if (deleteError) {
      console.warn('Commander table DELETE error:', deleteError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Delete Table' }
      });
    }

    // Audit log (M-16: safe Path-2 owner staff_id FK handling)
    if (authResult.staff) {
      const actor = await resolveSafeTableAuditActor(getSupabase(), authResult.staff);
      await logAction(AuditActions.TABLE_DELETE, {
        venueId: table.venue_id,
        staffId: actor.staffId,
        userId: actor.userId,
        targetId: tableId,
        targetType: 'commander_tables',
        targetName: `Table ${table.table_number}`,
        req
      });
    }

    return res.status(200).json({
      success: true,
      data: { message: 'Table Deleted Successfully' }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander table DELETE error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}
