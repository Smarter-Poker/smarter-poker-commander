/**
 * Seat Hold & Meal Break Floor Action API (Wave 3 - Lane 3)
 * POST /api/commander/floor/seat-hold-action
 *
 * Body:
 *   {
 *     action: 'extend' | 'pickup',
 *     venue_id?,
 *     table_number: number (1..999),
 *     seat_number: number (1..10),
 *     seat_id?: uuid,
 *     game_id?: uuid,
 *     session_id?: uuid,
 *     extend_minutes?: number (5..60, default 15)
 *   }
 *
 * - 'extend': resets away_since / paused_at cleanly (folding prior paused span
 *   into total_paused_minutes on timed sessions so players are never overcharged)
 *   and logs `seat_hold_extended`.
 * - 'pickup': verifies seat belongs to venue and is currently held / away /
 *   paused / on meal break (refuses 409 if the player is actively seated),
 *   releases commander_seats + commander_table_seats + paused session, safely
 *   recounts commander_games.current_players, looks up the top matching waiting
 *   player on commander_waitlist, logs `seat_hold_picked_up`, and returns
 *   `{ success: true, ok: true, released: true, table_number, seat_number, next_waitlist_player }`.
 *
 * Auth: STAFF (`guardStaff` + `denyCrossVenue` + `enforceVenueFloorPermission`).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { enforceVenueFloorPermission } from '../../../src/lib/commander/floorPermissions';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

export const SEAT_HOLD_ACTIONS = Object.freeze(['extend', 'pickup']);
export const DEFAULT_EXTEND_MINUTES = 15;
export const MIN_EXTEND_MINUTES = 5;
export const MAX_EXTEND_MINUTES = 60;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HELD_GAME_SEAT_STATUSES = new Set(['away', 'reserved']);
const HELD_SESSION_STATUSES = new Set(['paused', 'meal_break']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/seat-hold-action');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normGame(value) {
  return String(value || '').trim().toLowerCase();
}

function normStakes(value) {
  return String(value || '').replace(/[$\s]/g, '').toLowerCase();
}

export function validateSeatHoldActionBody(body) {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Request Body Is Required' };
  }
  const action = String(body.action || '').trim().toLowerCase();
  if (!SEAT_HOLD_ACTIONS.includes(action)) {
    return { ok: false, error: 'Action Must Be Extend Or Pickup' };
  }

  const tableNumber = Number(body.table_number);
  if (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > 999) {
    return { ok: false, error: 'Valid Table Number Is Required' };
  }

  const seatNumber = Number(body.seat_number);
  if (!Number.isInteger(seatNumber) || seatNumber < 1 || seatNumber > 10) {
    return { ok: false, error: 'Seat Number Must Be Between 1 And 10' };
  }

  const optionalUuids = {};
  for (const field of ['seat_id', 'game_id', 'session_id']) {
    const raw = body[field];
    if (raw === undefined || raw === null || raw === '') {
      optionalUuids[field] = null;
      continue;
    }
    const text = String(raw).trim();
    if (!UUID_RE.test(text)) {
      return { ok: false, error: `Invalid ${field.replace('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase())}` };
    }
    optionalUuids[field] = text;
  }

  let extendMinutes = DEFAULT_EXTEND_MINUTES;
  if (body.extend_minutes !== undefined && body.extend_minutes !== null && body.extend_minutes !== '') {
    const parsed = Number(body.extend_minutes);
    if (!Number.isInteger(parsed) || parsed < MIN_EXTEND_MINUTES || parsed > MAX_EXTEND_MINUTES) {
      return {
        ok: false,
        error: `Extend Minutes Must Be Between ${MIN_EXTEND_MINUTES} And ${MAX_EXTEND_MINUTES}`,
      };
    }
    extendMinutes = parsed;
  }

  return {
    ok: true,
    action,
    tableNumber,
    seatNumber,
    seatId: optionalUuids.seat_id,
    gameId: optionalUuids.game_id,
    sessionId: optionalUuids.session_id,
    extendMinutes,
  };
}

export function selectNextWaitlistPlayer(waitlistRows, game) {
  if (!Array.isArray(waitlistRows) || waitlistRows.length === 0) return null;
  const waiting = waitlistRows.filter((row) => row && row.status === 'waiting');
  if (waiting.length === 0) return null;

  const targetGame = normGame(game?.game_type);
  const targetStakes = normStakes(game?.stakes);

  let match = null;
  if (targetGame && targetStakes) {
    match = waiting.find(
      (row) => normGame(row.game_type) === targetGame && normStakes(row.stakes) === targetStakes
    ) || null;
  }
  if (!match && targetGame) {
    match = waiting.find((row) => normGame(row.game_type) === targetGame) || null;
  }
  if (!match && !targetGame) {
    match = waiting[0] || null;
  }
  if (!match) return null;

  return {
    id: match.id || null,
    player_name: match.player_name || 'Player',
    game_type: match.game_type || null,
    stakes: match.stakes || null,
    position: match.position ?? null,
  };
}

async function logSeatHoldAudit(supabase, {
  venueId,
  staff,
  action,
  targetId,
  metadata,
}) {
  try {
    let staffId = null;
    let userId = staff?.user_id || staff?.linked_user_id || null;
    if (staff?.id && UUID_RE.test(String(staff.id))) {
      const { data: staffRow, error: staffLookupErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();
      if (staffLookupErr) {
        console.warn('[Seat Hold Action] Staff audit lookup warning:', staffLookupErr.message || staffLookupErr);
      } else if (staffRow?.id) {
        staffId = staffRow.id;
      } else if (!userId) {
        userId = staff.id;
      }
    }

    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staffId,
      user_id: userId,
      actor_type: 'staff',
      action,
      action_category: normalizeAuditCategory('floor'),
      target_type: 'seat_hold',
      target_id: String(targetId),
      metadata: {
        ...metadata,
        staff_role: staff?.role || 'staff',
      },
    });
    if (auditErr) {
      console.warn('[Seat Hold Action] Audit insert warning:', auditErr.message || auditErr);
    }
  } catch (err) {
    console.warn('[Seat Hold Action] Audit exception:', err?.message || err);
  }
}

async function recountRunningGamePlayers(supabase, gameId) {
  const { data: remainingSeats, error: countErr } = await supabase
    .from('commander_seats')
    .select('id')
    .eq('game_id', gameId)
    .in('status', ['occupied', 'away'])
    .limit(30);
  if (countErr) return { error: countErr };
  const nextCount = Array.isArray(remainingSeats) ? remainingSeats.length : 0;
  const { error: updErr } = await supabase
    .from('commander_games')
    .update({ current_players: nextCount })
    .eq('id', gameId);
  return { count: nextCount, error: updErr || null };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const requestedVenue = body.venue_id;
    const venueId = requestedVenue !== undefined && requestedVenue !== null && requestedVenue !== ''
      ? requestedVenue
      : staff.venue_id;
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Seat Hold Action')) return;

    const supabase = getSupabase();
    if (!(await enforceVenueFloorPermission(supabase, res, staff, 'seat_waitlist', 'Managing Seat Holds'))) {
      return;
    }

    const parsed = validateSeatHoldActionBody(body);
    if (!parsed.ok) {
      return res.status(400).json({ success: false, error: parsed.error });
    }

    const { action, tableNumber, seatNumber, seatId, gameId, sessionId, extendMinutes } = parsed;

    // 1. Verify table belongs to this venue.
    const { data: tableRow, error: tableErr } = await supabase
      .from('commander_tables')
      .select('id, venue_id, table_number, game_type, stakes, mode, table_purpose')
      .eq('venue_id', venueId)
      .eq('table_number', tableNumber)
      .maybeSingle();

    if (tableErr) {
      console.warn('[Seat Hold Action] Table lookup error:', tableErr.message || tableErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Table' });
    }
    if (!tableRow) {
      return res.status(404).json({ success: false, error: 'Table Not Found At This Venue' });
    }
    if (denyCrossVenue(res, staff, tableRow, 'Table')) return;

    // 2. Load running/breaking game on this table + seat records + live session at (tableNumber, seatNumber) in parallel.
    const SESSION_SELECT = 'id, venue_id, table_number, seat_number, player_name, member_id, status, paused_at, total_paused_minutes, started_at, time_allocated_minutes, time_added_minutes';
    const [gamesResp, tableSeatResp, seatSessionResp, explicitSessionResp] = await Promise.all([
      supabase
        .from('commander_games')
        .select('id, venue_id, table_id, game_type, stakes, status, current_players')
        .eq('venue_id', venueId)
        .eq('table_id', tableRow.id)
        .in('status', ['running', 'breaking'])
        .limit(5),
      supabase
        .from('commander_table_seats')
        .select('venue_id, table_number, seat_number, status, player_name, member_id, away_status, away_since, seated_at')
        .eq('venue_id', venueId)
        .eq('table_number', tableNumber)
        .eq('seat_number', seatNumber)
        .maybeSingle(),
      supabase
        .from('commander_table_sessions')
        .select(SESSION_SELECT)
        .eq('venue_id', venueId)
        .eq('table_number', tableNumber)
        .eq('seat_number', seatNumber)
        .in('status', ['active', 'paused', 'meal_break'])
        .limit(1),
      sessionId
        ? supabase
          .from('commander_table_sessions')
          .select(SESSION_SELECT)
          .eq('id', sessionId)
          .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);

    if (gamesResp.error || tableSeatResp.error || seatSessionResp.error || explicitSessionResp.error) {
      console.warn('[Seat Hold Action] Seat state read error:', {
        gamesErr: gamesResp.error?.message || null,
        tableSeatErr: tableSeatResp.error?.message || null,
        seatSessionErr: seatSessionResp.error?.message || null,
        explicitSessionErr: explicitSessionResp.error?.message || null,
      });
      return res.status(500).json({ success: false, error: 'Failed To Load Seat Hold State' });
    }

    const tableGames = Array.isArray(gamesResp.data) ? gamesResp.data : [];
    let targetGame = null;
    if (gameId) {
      targetGame = tableGames.find((g) => String(g.id) === String(gameId)) || null;
      if (!targetGame) {
        const { data: explicitGame, error: expGameErr } = await supabase
          .from('commander_games')
          .select('id, venue_id, table_id, game_type, stakes, status, current_players')
          .eq('id', gameId)
          .maybeSingle();
        if (expGameErr) {
          return res.status(500).json({ success: false, error: 'Failed To Verify Game' });
        }
        if (explicitGame && denyCrossVenue(res, staff, explicitGame, 'Game')) return;
        if (!explicitGame || String(explicitGame.table_id) !== String(tableRow.id)) {
          return res.status(404).json({ success: false, error: 'Game Not Found At This Table' });
        }
        if (!['running', 'breaking'].includes(String(explicitGame.status || '').toLowerCase())) {
          return res.status(409).json({ success: false, error: 'Game Is No Longer Active' });
        }
        targetGame = explicitGame;
      }
    } else {
      targetGame = tableGames[0] || null;
    }

    const tableSeat = tableSeatResp.data || null;
    const liveSeatSession = Array.isArray(seatSessionResp.data)
      ? (seatSessionResp.data[0] || null)
      : (seatSessionResp.data || null);
    let session = liveSeatSession;
    if (sessionId) {
      const explicitSession = explicitSessionResp.data || null;
      if (explicitSession && denyCrossVenue(res, staff, explicitSession, 'Table Session')) return;
      if (!explicitSession) {
        return res.status(404).json({ success: false, error: 'Table Session Not Found' });
      }
      if (Number(explicitSession.table_number) !== tableNumber || Number(explicitSession.seat_number) !== seatNumber) {
        return res.status(400).json({ success: false, error: 'Session Does Not Match This Table And Seat' });
      }
      if (liveSeatSession && String(liveSeatSession.id) !== String(explicitSession.id)) {
        return res.status(409).json({ success: false, error: 'Seat Occupancy Changed - Refresh And Try Again' });
      }
      session = ['active', 'paused', 'meal_break'].includes(explicitSession.status) ? explicitSession : null;
    }
    if (session && denyCrossVenue(res, staff, session, 'Table Session')) return;
    if (session && !['active', 'paused', 'meal_break'].includes(session.status)) {
      session = null;
    }

    // Load game seat record if a running game or explicit seat_id exists.
    let gameSeat = null;
    if (seatId) {
      const { data: seatById, error: seatByIdErr } = await supabase
        .from('commander_seats')
        .select('id, game_id, seat_number, status, player_id, player_name, away_since, seated_at, session_id')
        .eq('id', seatId)
        .maybeSingle();
      if (seatByIdErr) {
        return res.status(500).json({ success: false, error: 'Failed To Load Game Seat' });
      }
      if (!seatById) {
        return res.status(404).json({ success: false, error: 'Game Seat Not Found' });
      }
      const seatGame = tableGames.find((g) => String(g.id) === String(seatById.game_id))
        || (targetGame && String(targetGame.id) === String(seatById.game_id) ? targetGame : null);
      if (!seatGame) {
        const { data: ownerGame, error: ownerGameErr } = await supabase
          .from('commander_games')
          .select('id, venue_id, table_id, game_type, stakes, status, current_players')
          .eq('id', seatById.game_id)
          .maybeSingle();
        if (ownerGameErr) {
          return res.status(500).json({ success: false, error: 'Failed To Verify Game Seat Ownership' });
        }
        if (!ownerGame) {
          return res.status(404).json({ success: false, error: 'Game Seat Not Found' });
        }
        if (denyCrossVenue(res, staff, ownerGame, 'Game Seat')) return;
        if (String(ownerGame.table_id) !== String(tableRow.id)) {
          return res.status(400).json({ success: false, error: 'Seat Does Not Belong To This Table' });
        }
        if (!['running', 'breaking'].includes(String(ownerGame.status || '').toLowerCase())) {
          return res.status(409).json({ success: false, error: 'Game Is No Longer Active' });
        }
        targetGame = ownerGame;
      }
      if (Number(seatById.seat_number) !== seatNumber) {
        return res.status(400).json({ success: false, error: 'Seat Does Not Match This Table And Seat' });
      }
      if (gameId && String(seatById.game_id) !== String(gameId)) {
        return res.status(400).json({ success: false, error: 'Seat Does Not Belong To This Game' });
      }
      gameSeat = seatById;
    } else if (targetGame) {
      const { data: seatByNum, error: seatByNumErr } = await supabase
        .from('commander_seats')
        .select('id, game_id, seat_number, status, player_id, player_name, away_since, seated_at, session_id')
        .eq('game_id', targetGame.id)
        .eq('seat_number', seatNumber)
        .maybeSingle();
      if (seatByNumErr) {
        return res.status(500).json({ success: false, error: 'Failed To Load Game Seat' });
      }
      gameSeat = seatByNum || null;
    }

    const isGameSeatHeld = Boolean(gameSeat && HELD_GAME_SEAT_STATUSES.has(String(gameSeat.status || '').toLowerCase()));
    const isTableSeatHeld = Boolean(
      tableSeat && tableSeat.status === 'occupied' && HELD_SESSION_STATUSES.has(String(tableSeat.away_status || '').toLowerCase())
    );
    const isSessionPaused = Boolean(session && HELD_SESSION_STATUSES.has(String(session.status || '').toLowerCase()));
    const hasAnyHold = isGameSeatHeld || isTableSeatHeld || isSessionPaused;

    const isPlayerActivelySeated = Boolean(
      (session && session.status === 'active')
      || (gameSeat && gameSeat.status === 'occupied' && !isSessionPaused && !isTableSeatHeld)
      || (tableSeat && tableSeat.status === 'occupied' && !tableSeat.away_status && !isSessionPaused && !isGameSeatHeld)
    );

    const playerName = gameSeat?.player_name || session?.player_name || tableSeat?.player_name || 'Player';
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (action === 'extend') {
      if (isPlayerActivelySeated && !hasAnyHold) {
        return res.status(409).json({
          success: false,
          error: 'Player Has Already Returned To This Seat',
        });
      }
      if (!hasAnyHold) {
        return res.status(404).json({
          success: false,
          error: 'No Active Seat Hold Or Meal Break Found At This Seat',
        });
      }

      const extendedUntilIso = new Date(nowMs + extendMinutes * 60000).toISOString();

      if (isSessionPaused && session?.id) {
        // Fold already-elapsed paused minutes into total_paused_minutes before
        // resetting paused_at so time-billed players are never overcharged.
        // Run session CAS FIRST (guarded on status + paused_at) so a concurrent
        // resume aborts with 409 before touching seat rows and never gets frozen.
        const priorPausedMin = session.paused_at
          ? Math.max(0, Math.round((nowMs - new Date(session.paused_at).getTime()) / 60000))
          : 0;
        const nextTotalPaused = (Number(session.total_paused_minutes) || 0) + priorPausedMin;
        let sessQuery = supabase
          .from('commander_table_sessions')
          .update({
            paused_at: nowIso,
            total_paused_minutes: nextTotalPaused,
            updated_at: nowIso,
          })
          .eq('id', session.id)
          .eq('venue_id', venueId)
          .in('status', ['paused', 'meal_break']);
        sessQuery = session.paused_at
          ? sessQuery.eq('paused_at', session.paused_at)
          : sessQuery.is('paused_at', null);
        const { data: sessUpdated, error: sessUpdErr } = await sessQuery.select('id');
        if (sessUpdErr) {
          console.warn('[Seat Hold Action] Extend commander_table_sessions error:', sessUpdErr.message || sessUpdErr);
          return res.status(500).json({ success: false, error: 'Failed To Extend Break Timer' });
        }
        if (!Array.isArray(sessUpdated) || sessUpdated.length === 0) {
          return res.status(409).json({
            success: false,
            error: 'Seat Status Changed - Refresh And Try Again',
          });
        }
      }

      if (isGameSeatHeld && gameSeat?.id) {
        const { data: gsUpdated, error: gsErr } = await supabase
          .from('commander_seats')
          .update({ away_since: nowIso })
          .eq('id', gameSeat.id)
          .in('status', ['away', 'reserved'])
          .select('id');
        if (gsErr) {
          console.warn('[Seat Hold Action] Extend commander_seats error:', gsErr.message || gsErr);
          return res.status(500).json({ success: false, error: 'Failed To Extend Seat Hold' });
        }
        if (!Array.isArray(gsUpdated) || gsUpdated.length === 0) {
          return res.status(409).json({
            success: false,
            error: 'Seat Status Changed - Refresh And Try Again',
          });
        }
      }

      if (isTableSeatHeld) {
        const { data: tsUpdated, error: tsErr } = await supabase
          .from('commander_table_seats')
          .update({ away_since: nowIso })
          .eq('venue_id', venueId)
          .eq('table_number', tableNumber)
          .eq('seat_number', seatNumber)
          .eq('status', 'occupied')
          .in('away_status', ['paused', 'meal_break'])
          .select('seat_number');
        if (tsErr) {
          console.warn('[Seat Hold Action] Extend commander_table_seats error:', tsErr.message || tsErr);
          return res.status(500).json({ success: false, error: 'Failed To Extend Seat Hold' });
        }
        if (!Array.isArray(tsUpdated) || tsUpdated.length === 0) {
          return res.status(409).json({
            success: false,
            error: 'Seat Status Changed - Refresh And Try Again',
          });
        }
      }

      await logSeatHoldAudit(supabase, {
        venueId,
        staff,
        action: 'seat_hold_extended',
        targetId: gameSeat?.id || session?.id || `T${tableNumber}-S${seatNumber}`,
        metadata: {
          table_number: tableNumber,
          seat_number: seatNumber,
          seat_id: gameSeat?.id || null,
          game_id: targetGame?.id || null,
          session_id: session?.id || null,
          player_name: playerName,
          extend_minutes: extendMinutes,
          extended_until: extendedUntilIso,
        },
      });

      return res.status(200).json({
        success: true,
        ok: true,
        extended: true,
        table_number: tableNumber,
        seat_number: seatNumber,
        player_name: playerName,
        extend_minutes: extendMinutes,
        extended_until: extendedUntilIso,
      });
    }

    // action === 'pickup'
    // Refuse 409 if the player is back and actively playing in this seat.
    if (isPlayerActivelySeated) {
      return res.status(409).json({
        success: false,
        error: 'Player Is Currently Active In This Seat - Cannot Pick Up',
      });
    }
    if (!hasAnyHold) {
      return res.status(404).json({
        success: false,
        error: 'No Held Or Away Seat Found At This Seat',
      });
    }

    // End paused / meal_break session atomically (only while still paused/meal_break).
    // Fail closed 409 if a cash-game timed session still has unused prepaid minutes
    // so floor pickup never silently forfeits prepaid time or skips auto-comps.
    if (isSessionPaused && session?.id) {
      const isTournamentTable = tableRow.mode === 'tournament' || tableRow.table_purpose === 'tournament';
      const allocatedMinutes = (Number(session.time_allocated_minutes) || 0) + (Number(session.time_added_minutes) || 0);
      if (!isTournamentTable && session.member_id && Number(session.time_allocated_minutes) > 0 && allocatedMinutes > 0) {
        const pausedSec = (Number(session.total_paused_minutes) || 0) * 60
          + (session.paused_at ? Math.max(0, Math.floor((nowMs - new Date(session.paused_at).getTime()) / 1000)) : 0);
        const startedMs = session.started_at ? new Date(session.started_at).getTime() : nowMs;
        const elapsedSec = Math.max(0, Math.floor((nowMs - startedMs) / 1000) - pausedSec);
        const unusedMinutes = Math.floor(Math.max(0, allocatedMinutes * 60 - elapsedSec) / 60);
        if (unusedMinutes > 0) {
          return res.status(409).json({
            success: false,
            error: `Seat Has ${unusedMinutes} Unused Prepaid Minutes - Settle Via Dealer Unseat Or Time Billing First`,
          });
        }
      }

      const priorPausedMin = session.paused_at
        ? Math.max(0, Math.round((nowMs - new Date(session.paused_at).getTime()) / 60000))
        : 0;
      const nextTotalPaused = (Number(session.total_paused_minutes) || 0) + priorPausedMin;
      const { data: endedRows, error: endErr } = await supabase
        .from('commander_table_sessions')
        .update({
          status: 'ended',
          ended_at: nowIso,
          ended_by: 'floor_pickup',
          paused_at: null,
          total_paused_minutes: nextTotalPaused,
          updated_at: nowIso,
        })
        .eq('id', session.id)
        .eq('venue_id', venueId)
        .in('status', ['paused', 'meal_break'])
        .select('id');
      if (endErr) {
        console.warn('[Seat Hold Action] End session error:', endErr.message || endErr);
        return res.status(500).json({ success: false, error: 'Failed To End Paused Session' });
      }
      if (!Array.isArray(endedRows) || endedRows.length === 0) {
        return res.status(409).json({
          success: false,
          error: 'Seat Status Changed - Refresh And Try Again',
        });
      }
    }

    // Release game seat (clearing session_id too) and safely recount running game players.
    if (gameSeat?.id) {
      let releaseSeatQuery = supabase
        .from('commander_seats')
        .update({
          status: 'empty',
          player_id: null,
          player_name: null,
          buyin_amount: null,
          seated_at: null,
          away_since: null,
          session_id: null,
        })
        .eq('id', gameSeat.id);
      if (!isSessionPaused) {
        releaseSeatQuery = releaseSeatQuery.in('status', ['away', 'reserved']);
      }
      const { data: releasedSeatRows, error: releaseSeatErr } = await releaseSeatQuery.select('id');
      if (releaseSeatErr) {
        console.warn('[Seat Hold Action] Release commander_seats error:', releaseSeatErr.message || releaseSeatErr);
        return res.status(500).json({ success: false, error: 'Failed To Release Game Seat' });
      }
      if (!isSessionPaused && (!Array.isArray(releasedSeatRows) || releasedSeatRows.length === 0)) {
        return res.status(409).json({
          success: false,
          error: 'Seat Status Changed - Refresh And Try Again',
        });
      }

      if (gameSeat.game_id) {
        const recount = await recountRunningGamePlayers(supabase, gameSeat.game_id);
        if (recount.error) {
          console.warn('[Seat Hold Action] Recount current_players warning:', recount.error.message || recount.error);
        }
      }
    }

    // Clear mirrored physical table seat record.
    if (tableSeat) {
      let releaseTsQuery = supabase
        .from('commander_table_seats')
        .update({
          status: 'empty',
          player_name: null,
          member_id: null,
          seated_at: null,
          away_status: null,
          away_since: null,
        })
        .eq('venue_id', venueId)
        .eq('table_number', tableNumber)
        .eq('seat_number', seatNumber);
      if (!isSessionPaused && !isGameSeatHeld) {
        releaseTsQuery = releaseTsQuery.eq('status', 'occupied').in('away_status', ['paused', 'meal_break']);
      }
      const { data: releasedTsRows, error: releaseTsErr } = await releaseTsQuery.select('seat_number');
      if (releaseTsErr) {
        console.warn('[Seat Hold Action] Release commander_table_seats error:', releaseTsErr.message || releaseTsErr);
        return res.status(500).json({ success: false, error: 'Failed To Release Table Seat' });
      }
      if (!isSessionPaused && !isGameSeatHeld && (!Array.isArray(releasedTsRows) || releasedTsRows.length === 0)) {
        return res.status(409).json({
          success: false,
          error: 'Seat Status Changed - Refresh And Try Again',
        });
      }
    }

    // Look up the top waiting player on commander_waitlist for this game/stakes.
    let nextWaitlistPlayer = null;
    try {
      const { data: waitlistRows, error: wlErr } = await supabase
        .from('commander_waitlist')
        .select('id, player_name, game_type, stakes, position, status, created_at')
        .eq('venue_id', venueId)
        .eq('status', 'waiting')
        .order('position', { ascending: true })
        .order('created_at', { ascending: true })
        .limit(50);
      if (wlErr) {
        console.warn('[Seat Hold Action] Waitlist lookup warning:', wlErr.message || wlErr);
      } else {
        nextWaitlistPlayer = selectNextWaitlistPlayer(waitlistRows, targetGame || tableRow);
      }
    } catch (wlEx) {
      console.warn('[Seat Hold Action] Waitlist lookup exception:', wlEx?.message || wlEx);
    }

    await logSeatHoldAudit(supabase, {
      venueId,
      staff,
      action: 'seat_hold_picked_up',
      targetId: gameSeat?.id || session?.id || `T${tableNumber}-S${seatNumber}`,
      metadata: {
        table_number: tableNumber,
        seat_number: seatNumber,
        seat_id: gameSeat?.id || null,
        game_id: targetGame?.id || null,
        session_id: session?.id || null,
        player_name: playerName,
        next_waitlist_player: nextWaitlistPlayer,
      },
    });

    return res.status(200).json({
      success: true,
      ok: true,
      released: true,
      table_number: tableNumber,
      seat_number: seatNumber,
      player_name: playerName,
      next_waitlist_player: nextWaitlistPlayer,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] Seat Hold Action:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
