/**
 * Seat Hold & Meal Break Floor Action API (Wave 3 - Lane 3; Wave 4 Tablet Incoming Holds)
 * POST /api/commander/floor/seat-hold-action
 *
 * Body:
 *   {
 *     action: 'extend' | 'pickup' | 'hold_arrived' | 'hold_release_expired',
 *     venue_id?,
 *     table_number: number (1..999),
 *     seat_number: number (1..10),
 *     seat_id?: uuid,
 *     game_id?: uuid,
 *     session_id?: uuid,
 *     waitlist_id?: uuid,
 *     release_status?: 'waiting' | 'no_show' | 'passed',
 *     extend_minutes?: number (5..60, default 15)
 *   }
 *
 * - 'extend' (STAFF ONLY): resets away_since / paused_at cleanly (folding prior paused span
 *   into total_paused_minutes on timed sessions so players are never overcharged)
 *   and logs `seat_hold_extended`.
 * - 'pickup' (STAFF ONLY): verifies seat belongs to venue and is currently held / away /
 *   paused / on meal break (refuses 409 if the player is actively seated),
 *   releases commander_seats + commander_table_seats + paused session, safely
 *   recounts commander_games.current_players, looks up the top matching waiting
 *   player on commander_waitlist, logs `seat_hold_picked_up`, and returns
 *   `{ success: true, ok: true, released: true, table_number, seat_number, next_waitlist_player }`.
 * - 'hold_arrived' (STAFF OR TABLE-LOCKED PAIRED TABLET): marks a called waitlist / must-move
 *   incoming hold at (table_number, seat_number) as actively seated and broadcasts table_sync.
 * - 'hold_release_expired' (STAFF OR TABLE-LOCKED PAIRED TABLET): releases an incoming hold back
 *   to open seat + waitlist 'passed' by default (or explicit 'waiting' when requested by staff
 *   on an unexpired hold). Paired device callers are strictly blocked with 409 unless
 *   `hold_expires_at` is in the past; staff may release early.
 *
 * Auth: STAFF (`guardStaff` / `resolveTableTabletCaller({ allowDevice: false })`) for extend/pickup;
 *       STAFF or table-locked DEVICE (`resolveTableTabletCaller({ allowDevice: true })`) for hold_arrived/hold_release_expired.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { closeDepartedPlayerSessions } from '../../../src/lib/commander/playerSessionClose';
import { ensureActivePlayerSession } from '../../../src/lib/commander/resolveMemberUserId';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { enforceVenueFloorPermission } from '../../../src/lib/commander/floorPermissions';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { seatWaitlistAtomic } from '../../../src/lib/commander/seatWaitlistAtomic';
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../src/lib/commander/selfExclusionGuard';
import { enforceVenueAdmissionGates } from '../sessions/index';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  isTournamentTableRow,
  broadcastTableSync,
} from '../../../src/lib/commander/tableTabletAuth';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../src/lib/commander/serviceRequestReroute';

export const SEAT_HOLD_ACTIONS = Object.freeze(['extend', 'pickup', 'hold_arrived', 'hold_release_expired']);
export const TABLET_HOLD_ACTIONS = new Set(['hold_arrived', 'hold_release_expired']);
export const DEFAULT_EXTEND_MINUTES = 15;
export const MIN_EXTEND_MINUTES = 5;
export const MAX_EXTEND_MINUTES = 60;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HELD_GAME_SEAT_STATUSES = new Set(['away', 'reserved']);
const HELD_SESSION_STATUSES = new Set(['paused', 'meal_break']);
const SEAT_HOLD_TAG_RE = /\[SEAT_HOLD:T(\d+)(?::S(\d+))?\]/i;
const SEAT_HOLD_TAG_GLOBAL_RE = /\[SEAT_HOLD:T\d+(?::S\d+)?\]/gi;
const VALID_RELEASE_STATUSES = new Set(['waiting', 'no_show', 'passed']);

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

function isWaitlistDeadlineOrChangedError(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toUpperCase();
  return (
    code === 'P0001'
    || msg.includes('WAITLIST_DEADLINE_ELAPSED')
    || msg.includes('WAITLIST_CHANGED')
  );
}

export function validateSeatHoldActionBody(body) {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Request Body Is Required' };
  }
  const action = String(body.action || '').trim().toLowerCase();
  if (!SEAT_HOLD_ACTIONS.includes(action)) {
    return { ok: false, error: 'Action Must Be Extend, Pickup, Hold Arrived, Or Hold Release Expired' };
  }

  const tableNumber = Number(body.table_number);
  if (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > 999) {
    return { ok: false, error: 'Valid Table Number Is Required' };
  }

  const optionalUuids = {};
  for (const field of ['seat_id', 'game_id', 'session_id', 'waitlist_id']) {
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

  const rawSeat = body.seat_number;
  const hasSeatNumber = rawSeat !== undefined && rawSeat !== null && String(rawSeat).trim() !== '';
  let seatNumber = null;
  if (hasSeatNumber) {
    const parsedSeat = Number(rawSeat);
    if (!Number.isInteger(parsedSeat) || parsedSeat < 1 || parsedSeat > 10) {
      return { ok: false, error: 'Seat Number Must Be Between 1 And 10' };
    }
    seatNumber = parsedSeat;
  } else if (!TABLET_HOLD_ACTIONS.has(action) || !optionalUuids.waitlist_id) {
    return { ok: false, error: 'Seat Number Must Be Between 1 And 10' };
  }

  let releaseStatus = action === 'hold_release_expired' ? 'passed' : 'waiting';
  const rawRelease = body.release_status ?? body.waitlist_status;
  if (rawRelease !== undefined && rawRelease !== null && String(rawRelease).trim() !== '') {
    const normalized = String(rawRelease).trim().toLowerCase();
    if (!VALID_RELEASE_STATUSES.has(normalized)) {
      return { ok: false, error: 'Release Status Must Be Waiting, Passed, Or No Show' };
    }
    releaseStatus = normalized === 'no_show' ? 'passed' : normalized;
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
    waitlistId: optionalUuids.waitlist_id,
    releaseStatus,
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
  actorType = 'staff',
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
      actor_type: actorType === 'api' ? 'api' : 'staff',
      action,
      action_category: normalizeAuditCategory('floor'),
      target_type: 'seat_hold',
      target_id: String(targetId),
      metadata: {
        ...metadata,
        actor_access: actorType === 'api' ? 'device' : 'staff',
        staff_role: staff?.role || (actorType === 'api' ? 'table_tablet' : 'staff'),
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

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawAction = String(body.action || '').trim().toLowerCase();
    const isTabletHoldAction = TABLET_HOLD_ACTIONS.has(rawAction);
    const supabase = getSupabase();

    // Paired table devices are permitted STRICTLY for table-scoped incoming hold actions
    // (`hold_arrived` and `hold_release_expired`). All existing staff actions (`extend`, `pickup`)
    // remain strictly staff-only (`allowDevice: false`).
    const caller = await resolveTableTabletCaller(req, res, supabase, {
      allowDevice: isTabletHoldAction,
    });
    if (!caller.ok) return;

    const staff = caller.access === 'staff' ? caller.staff : null;
    const scopeActor = { venue_id: caller.venueId };
    const requestedVenue = body.venue_id;
    const venueId = requestedVenue !== undefined && requestedVenue !== null && requestedVenue !== ''
      ? requestedVenue
      : caller.venueId;
    if (denyCrossVenue(res, scopeActor, { venue_id: venueId }, 'Seat Hold Action')) return;

    if (caller.access === 'staff') {
      if (!(await enforceVenueFloorPermission(supabase, res, staff, 'seat_waitlist', 'Managing Seat Holds'))) {
        return;
      }
    }

    const parsed = validateSeatHoldActionBody(body);
    if (!parsed.ok) {
      return res.status(400).json({ success: false, error: parsed.error });
    }

    const {
      action,
      tableNumber,
      seatNumber,
      seatId,
      gameId,
      sessionId,
      waitlistId,
      releaseStatus,
      extendMinutes,
    } = parsed;

    if (denyWrongDeviceTable(res, caller, tableNumber)) return;

    // 1. Verify table belongs to this venue.
    const { data: tableRow, error: tableErr } = await supabase
      .from('commander_tables')
      .select('id, venue_id, table_number, max_seats, game_type, stakes, mode, table_purpose, tournament_id')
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
    if (denyCrossVenue(res, scopeActor, tableRow, 'Table')) return;

    // 1b. Handle table-scoped incoming hold arrival / expired hold release (waitlist / must-move)
    if (isTabletHoldAction) {
      if (isTournamentTableRow(tableRow)) {
        return res.status(400).json({
          success: false,
          code: 'TOURNAMENT_TABLE_UNSUPPORTED',
          error: 'Cash Seat Hold Actions Are Not Supported On Tournament Tables',
        });
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      const [gamesResp, tableSeatResp, settingsResp, waitlistResp] = await Promise.all([
        supabase
          .from('commander_games')
          .select('id, venue_id, table_id, game_type, stakes, status, current_players')
          .eq('venue_id', venueId)
          .eq('table_id', tableRow.id)
          .in('status', ['waiting', 'running', 'breaking'])
          .limit(5),
        seatNumber !== null
          ? supabase
            .from('commander_table_seats')
            .select('venue_id, table_number, seat_number, status, player_name, member_id, away_status, away_since, seated_at')
            .eq('venue_id', venueId)
            .eq('table_number', tableNumber)
            .eq('seat_number', seatNumber)
            .maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        supabase
          .from('commander_venue_settings')
          .select('call_timeout_minutes')
          .eq('venue_id', venueId)
          .maybeSingle(),
        waitlistId
          ? supabase
            .from('commander_waitlist')
            .select('id, venue_id, player_id, player_name, player_phone, game_id, game_type, stakes, status, notes, call_expires_at, hold_expires_at, last_called_at')
            .eq('id', waitlistId)
            .maybeSingle()
          : supabase
            .from('commander_waitlist')
            .select('id, venue_id, player_id, player_name, player_phone, game_id, game_type, stakes, status, notes, call_expires_at, hold_expires_at, last_called_at')
            .eq('venue_id', venueId)
            .eq('status', 'called')
            .limit(100),
      ]);

      if (gamesResp.error || tableSeatResp.error || waitlistResp.error) {
        console.warn('[Seat Hold Action] Incoming hold read error:', {
          gamesErr: gamesResp.error?.message || null,
          tableSeatErr: tableSeatResp.error?.message || null,
          waitlistErr: waitlistResp.error?.message || null,
        });
        return res.status(500).json({ success: false, error: 'Failed To Load Incoming Hold State' });
      }

      const tableGames = Array.isArray(gamesResp.data) ? gamesResp.data : [];
      const tableGameIds = new Set(tableGames.map((g) => String(g.id)));
      const targetGame = (gameId ? tableGames.find((g) => String(g.id) === String(gameId)) : null) || tableGames[0] || null;
      let tableSeat = tableSeatResp.data || null;
      const callTimeoutMin = Number(settingsResp.data?.call_timeout_minutes) > 0
        ? Number(settingsResp.data.call_timeout_minutes)
        : 5;

      let effectiveSeatNumber = seatNumber;
      let waitlistRow = null;
      if (waitlistId) {
        const row = waitlistResp.data || null;
        if (!row) {
          return res.status(404).json({ success: false, error: 'Waitlist Hold Not Found' });
        }
        if (denyCrossVenue(res, scopeActor, row, 'Waitlist Entry')) return;
        if (row.status !== 'called') {
          return res.status(409).json({
            success: false,
            code: 'WAITLIST_CHANGED',
            error: 'Waitlist Entry Is No Longer Called For This Seat',
          });
        }
        const tag = SEAT_HOLD_TAG_RE.exec(typeof row.notes === 'string' ? row.notes : '');
        const tagTable = tag ? Number(tag[1]) : null;
        const tagSeat = tag && tag[2] ? Number(tag[2]) : null;
        if (tagTable !== null && tagTable !== tableNumber) {
          return res.status(403).json({ success: false, error: 'Seat Hold Belongs To Another Table' });
        }
        if (tagSeat !== null && effectiveSeatNumber !== null && tagSeat !== effectiveSeatNumber) {
          return res.status(400).json({ success: false, error: 'Seat Hold Does Not Match This Seat' });
        }
        if (tagTable === null && (!row.game_id || !tableGameIds.has(String(row.game_id)))) {
          return res.status(403).json({
            success: false,
            code: 'WAITLIST_NOT_ON_TABLE',
            error: 'Seat Hold Belongs To Another Table Or Is Not Linked To This Table',
          });
        }
        if (effectiveSeatNumber === null && tagSeat !== null) {
          effectiveSeatNumber = tagSeat;
        }
        waitlistRow = row;
      } else {
        const candidates = Array.isArray(waitlistResp.data) ? waitlistResp.data : [];
        waitlistRow = candidates.find((row) => {
          if (!row || row.status !== 'called') return false;
          const tag = SEAT_HOLD_TAG_RE.exec(typeof row.notes === 'string' ? row.notes : '');
          if (tag) {
            return Number(tag[1]) === tableNumber && (!tag[2] || Number(tag[2]) === effectiveSeatNumber);
          }
          if (row.game_id && tableGameIds.has(String(row.game_id))) {
            if (tableSeat?.player_name && row.player_name) {
              return String(tableSeat.player_name).trim().toLowerCase() === String(row.player_name).trim().toLowerCase();
            }
            return true;
          }
          return false;
        }) || null;
      }

      // If hold_arrived was submitted for a game-matched waitlist entry with seat_number: null,
      // resolve a reserved seat matching this player or the lowest open seat on the table
      // (never casting null to 0).
      if (action === 'hold_arrived' && effectiveSeatNumber === null && waitlistRow) {
        const maxSeats = Number.isInteger(Number(tableRow.max_seats)) && Number(tableRow.max_seats) >= 1
          ? Math.min(10, Number(tableRow.max_seats))
          : 9;
        const [allTsResp, allSessResp, allGsResp] = await Promise.all([
          supabase
            .from('commander_table_seats')
            .select('seat_number, status, player_name, member_id, away_status, away_since, seated_at')
            .eq('venue_id', venueId)
            .eq('table_number', tableNumber)
            .limit(20),
          supabase
            .from('commander_table_sessions')
            .select('seat_number, status')
            .eq('venue_id', venueId)
            .eq('table_number', tableNumber)
            .in('status', ['active', 'paused', 'meal_break'])
            .limit(20),
          targetGame
            ? supabase
              .from('commander_seats')
              .select('seat_number, status, player_name')
              .eq('game_id', targetGame.id)
              .limit(20)
            : Promise.resolve({ data: [], error: null }),
        ]);
        if (allTsResp.error || allSessResp.error || allGsResp.error) {
          return res.status(503).json({
            success: false,
            code: 'SEAT_CHECK_UNAVAILABLE',
            error: 'Could Not Verify Seat Occupancy - Try Again',
          });
        }
        const allTs = Array.isArray(allTsResp.data) ? allTsResp.data : [];
        const allSess = Array.isArray(allSessResp.data) ? allSessResp.data : [];
        const allGs = Array.isArray(allGsResp.data) ? allGsResp.data : [];
        const occupiedSeats = new Set();
        for (const s of allSess) {
          if (Number.isInteger(Number(s.seat_number))) occupiedSeats.add(Number(s.seat_number));
        }
        for (const ts of allTs) {
          if (ts.status === 'occupied' && Number.isInteger(Number(ts.seat_number))) {
            occupiedSeats.add(Number(ts.seat_number));
          }
        }
        for (const gs of allGs) {
          if ((gs.status === 'occupied' || gs.status === 'away') && Number.isInteger(Number(gs.seat_number))) {
            occupiedSeats.add(Number(gs.seat_number));
          }
        }
        const normHoldName = String(waitlistRow.player_name || '').trim().toLowerCase();
        const reservedMatch = allTs.find(
          (ts) => ts.status === 'reserved'
            && !occupiedSeats.has(Number(ts.seat_number))
            && (!normHoldName || !ts.player_name || String(ts.player_name).trim().toLowerCase() === normHoldName)
        );
        if (reservedMatch && Number.isInteger(Number(reservedMatch.seat_number))) {
          effectiveSeatNumber = Number(reservedMatch.seat_number);
          tableSeat = reservedMatch;
        } else {
          for (let sn = 1; sn <= maxSeats; sn += 1) {
            if (!occupiedSeats.has(sn)) {
              effectiveSeatNumber = sn;
              break;
            }
          }
        }
        if (effectiveSeatNumber === null) {
          return res.status(409).json({
            success: false,
            code: 'SEAT_OCCUPIED',
            error: 'No Open Seat Available At This Table',
          });
        }
      }

      if (effectiveSeatNumber !== null && !tableSeat && seatNumber === null) {
        const { data: resolvedTs, error: resolvedTsErr } = await supabase
          .from('commander_table_seats')
          .select('venue_id, table_number, seat_number, status, player_name, member_id, away_status, away_since, seated_at')
          .eq('venue_id', venueId)
          .eq('table_number', tableNumber)
          .eq('seat_number', effectiveSeatNumber)
          .maybeSingle();
        if (resolvedTsErr) {
          return res.status(500).json({ success: false, error: 'Failed To Load Table Seat' });
        }
        tableSeat = resolvedTs || null;
      }

      let gameSeat = null;
      if (targetGame && effectiveSeatNumber !== null) {
        const { data: gsRow, error: gsErr } = await supabase
          .from('commander_seats')
          .select('id, game_id, seat_number, status, player_id, player_name, away_since, seated_at, session_id')
          .eq('game_id', targetGame.id)
          .eq('seat_number', effectiveSeatNumber)
          .maybeSingle();
        if (gsErr) {
          return res.status(500).json({ success: false, error: 'Failed To Load Game Seat' });
        }
        gameSeat = gsRow || null;
      }

      const isTableSeatIncomingHeld = Boolean(tableSeat && String(tableSeat.status || '').toLowerCase() === 'reserved');
      const isGameSeatReserved = Boolean(gameSeat && String(gameSeat.status || '').toLowerCase() === 'reserved');
      if (!waitlistRow && !isTableSeatIncomingHeld && !isGameSeatReserved) {
        return res.status(404).json({
          success: false,
          error: 'No Incoming Seat Hold Found At This Seat',
        });
      }

      const holdExpiresAt = waitlistRow?.hold_expires_at
        || waitlistRow?.call_expires_at
        || (waitlistRow?.last_called_at && Number.isFinite(Date.parse(waitlistRow.last_called_at))
          ? new Date(Date.parse(waitlistRow.last_called_at) + callTimeoutMin * 60000).toISOString()
          : (tableSeat?.away_since && Number.isFinite(Date.parse(tableSeat.away_since))
            ? new Date(Date.parse(tableSeat.away_since) + callTimeoutMin * 60000).toISOString()
            : null));
      const holdPlayerName = waitlistRow?.player_name || tableSeat?.player_name || gameSeat?.player_name || 'Player';
      const actorType = caller.access === 'device' ? 'api' : 'staff';

      if (action === 'hold_arrived') {
        const { data: liveSessions, error: liveSessionErr } = await supabase
          .from('commander_table_sessions')
          .select('id, status, player_name')
          .eq('venue_id', venueId)
          .eq('table_number', tableNumber)
          .eq('seat_number', effectiveSeatNumber)
          .in('status', ['active', 'paused', 'meal_break'])
          .limit(1);

        if (liveSessionErr) {
          console.warn('[Seat Hold Action] hold_arrived live session check error:', liveSessionErr.message || liveSessionErr);
          return res.status(503).json({
            success: false,
            code: 'SEAT_CHECK_UNAVAILABLE',
            error: 'Could Not Verify Seat Occupancy - Try Again',
          });
        }

        const hasLiveTimedSession = Array.isArray(liveSessions) && liveSessions.length > 0;
        const occupiedByTableSeat = Boolean(tableSeat && tableSeat.status === 'occupied');
        const occupiedByGameSeat = Boolean(
          gameSeat
          && (gameSeat.status === 'occupied' || gameSeat.status === 'away')
        );
        if (hasLiveTimedSession || occupiedByTableSeat || occupiedByGameSeat) {
          return res.status(409).json({
            success: false,
            code: 'SEAT_OCCUPIED',
            error: 'Seat Is Already Occupied Or Has An Active Timed Session',
          });
        }

        // Responsible Gaming + Membership / Texas Prepaid Card-Time Gate (H-29)
        const holdPlayerId = waitlistRow?.player_id || gameSeat?.player_id || null;
        const holdMemberId = tableSeat?.member_id || null;
        const holdPlayerPhone = waitlistRow?.player_phone || null;
        if (holdMemberId) {
          const admissionBlocked = await enforceVenueAdmissionGates(supabase, res, {
            venueId,
            playerId: holdPlayerId,
            memberId: holdMemberId,
            playerPhone: holdPlayerPhone,
          });
          if (admissionBlocked) return;
        } else if (holdPlayerId || holdPlayerPhone) {
          const exclusionCheck = await checkPlayerSelfExclusion(supabase, {
            venueId,
            playerId: holdPlayerId,
            memberId: null,
            playerPhone: holdPlayerPhone,
          });
          if (exclusionCheck.excluded) {
            return res.status(403).json({
              success: false,
              code: 'SELF_EXCLUDED',
              error: {
                code: 'SELF_EXCLUDED',
                message: 'Player Has An Active Self-Exclusion And Cannot Check In At This Time.',
                exclusion_type: exclusionCheck.exclusion_type,
                expires_at: exclusionCheck.expires_at,
              },
            });
          }
          if (exclusionCheck.unavailable) {
            return res.status(503).json({
              success: false,
              code: 'EXCLUSION_CHECK_UNAVAILABLE',
              error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE },
            });
          }
        }

        let effectiveSeatedAt = nowIso;
        const canSeatAtomically = Boolean(
          waitlistRow
          && targetGame
          && ['waiting', 'running'].includes(String(targetGame.status || '').toLowerCase())
        );

        if (canSeatAtomically) {
          // commander_seat_waitlist_atomic requires status='empty' on commander_seats and
          // commander_table_seats; temporarily vacate any 'reserved' hold mirror for this seat
          // and restore it if the atomic RPC declines.
          let vacatedTableSeat = false;
          let vacatedGameSeat = false;
          const restoreReservedSeats = async () => {
            if (vacatedTableSeat && tableSeat) {
              const { error: restoreTableErr } = await supabase
                .from('commander_table_seats')
                .update({
                  status: 'reserved',
                  player_name: tableSeat.player_name ?? null,
                  member_id: tableSeat.member_id ?? null,
                  seated_at: tableSeat.seated_at ?? null,
                  away_status: tableSeat.away_status ?? null,
                  away_since: tableSeat.away_since ?? null,
                })
                .eq('venue_id', venueId)
                .eq('table_number', tableNumber)
                .eq('seat_number', effectiveSeatNumber)
                .eq('status', 'empty');
              if (restoreTableErr) {
                console.warn('[Seat Hold Action] Restore reserved table seat warning:', restoreTableErr.message || restoreTableErr);
              }
            }
            if (vacatedGameSeat && gameSeat?.id) {
              const { error: restoreGameErr } = await supabase
                .from('commander_seats')
                .update({
                  status: 'reserved',
                  player_id: gameSeat.player_id ?? null,
                  player_name: gameSeat.player_name ?? null,
                  seated_at: gameSeat.seated_at ?? null,
                  away_since: gameSeat.away_since ?? null,
                })
                .eq('id', gameSeat.id)
                .eq('status', 'empty');
              if (restoreGameErr) {
                console.warn('[Seat Hold Action] Restore reserved game seat warning:', restoreGameErr.message || restoreGameErr);
              }
            }
          };

          if (isTableSeatIncomingHeld) {
            const { error: vacTsErr } = await supabase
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
              .eq('seat_number', effectiveSeatNumber)
              .eq('status', 'reserved');
            if (vacTsErr) {
              console.warn('[Seat Hold Action] hold_arrived vacate reserved table_seat error:', vacTsErr.message || vacTsErr);
              return res.status(500).json({ success: false, error: 'Failed To Prepare Reserved Seat' });
            }
            vacatedTableSeat = true;
          }

          if (isGameSeatReserved && gameSeat?.id) {
            const { error: vacGsErr } = await supabase
              .from('commander_seats')
              .update({
                status: 'empty',
                player_id: null,
                player_name: null,
                seated_at: null,
                away_since: null,
              })
              .eq('id', gameSeat.id)
              .eq('status', 'reserved');
            if (vacGsErr) {
              await restoreReservedSeats();
              console.warn('[Seat Hold Action] hold_arrived vacate reserved commander_seat error:', vacGsErr.message || vacGsErr);
              return res.status(500).json({ success: false, error: 'Failed To Prepare Reserved Seat' });
            }
            vacatedGameSeat = true;
          }

          let atomicStatus = 200;
          let atomicBody = null;
          const captureRes = {
            status(code) { atomicStatus = code; return this; },
            json(payload) { atomicBody = payload; return this; },
          };
          const atomicDb = {
            rpc: async (fnName, params) => {
              const result = await supabase.rpc(fnName, params);
              if (result?.error && isWaitlistDeadlineOrChangedError(result.error)) {
                return {
                  ...result,
                  error: {
                    ...result.error,
                    message: 'WAITLIST_CHANGED',
                  },
                };
              }
              return result;
            },
          };

          const receipt = await seatWaitlistAtomic(atomicDb, captureRes, {
            entry: waitlistRow,
            gameId: targetGame.id,
            tableId: tableRow.id,
            tableNumber,
            seatNumber: effectiveSeatNumber,
            buyin: null,
            moving: null,
          });

          if (!receipt) {
            await restoreReservedSeats();
            const errCode = atomicBody?.error?.code || 'SEAT_UNCONFIRMED';
            if (errCode === 'WAITLIST_DEADLINE_ELAPSED' || errCode === 'WAITLIST_CHANGED') {
              return res.status(409).json({
                success: false,
                code: 'WAITLIST_CHANGED',
                error: {
                  code: 'WAITLIST_CHANGED',
                  message: 'This Waitlist Entry Changed Or Expired. Refresh The List.',
                },
              });
            }
            return res.status(atomicStatus).json({
              success: false,
              code: errCode,
              error: atomicBody?.error || { code: errCode, message: 'Failed To Seat Arrived Player' },
            });
          }

          effectiveSeatedAt = receipt.seated_at || nowIso;
        } else {
          if (waitlistRow) {
            const { data: wlUpdated, error: wlErr } = await supabase
              .from('commander_waitlist')
              .update({ status: 'seated', seated_at: nowIso })
              .eq('id', waitlistRow.id)
              .eq('venue_id', venueId)
              .eq('status', 'called')
              .select('id');
            if (wlErr) {
              if (isWaitlistDeadlineOrChangedError(wlErr)) {
                return res.status(409).json({
                  success: false,
                  code: 'WAITLIST_CHANGED',
                  error: {
                    code: 'WAITLIST_CHANGED',
                    message: 'This Waitlist Entry Changed Or Expired. Refresh The List.',
                  },
                });
              }
              console.warn('[Seat Hold Action] hold_arrived waitlist update error:', wlErr.message || wlErr);
              return res.status(500).json({ success: false, error: 'Failed To Mark Waitlist Entry Seated' });
            }
            if (!Array.isArray(wlUpdated) || wlUpdated.length === 0) {
              return res.status(409).json({
                success: false,
                code: 'WAITLIST_CHANGED',
                error: 'Seat Hold Status Changed - Refresh And Try Again',
              });
            }
          }

          const seatMirrorPayload = {
            status: 'occupied',
            player_name: holdPlayerName,
            member_id: tableSeat?.member_id || null,
            seated_at: nowIso,
            away_status: null,
            away_since: null,
          };
          if (tableSeat) {
            const { error: tsErr } = await supabase
              .from('commander_table_seats')
              .update(seatMirrorPayload)
              .eq('venue_id', venueId)
              .eq('table_number', tableNumber)
              .eq('seat_number', effectiveSeatNumber);
            if (tsErr) {
              console.warn('[Seat Hold Action] hold_arrived table_seats update error:', tsErr.message || tsErr);
              return res.status(500).json({ success: false, error: 'Failed To Seat Arrived Player' });
            }
          } else {
            const { error: tsInsErr } = await supabase
              .from('commander_table_seats')
              .insert({
                venue_id: venueId,
                table_number: tableNumber,
                seat_number: effectiveSeatNumber,
                ...seatMirrorPayload,
              });
            if (tsInsErr) {
              console.warn('[Seat Hold Action] hold_arrived table_seats insert error:', tsInsErr.message || tsInsErr);
              return res.status(500).json({ success: false, error: 'Failed To Seat Arrived Player' });
            }
          }

          if (targetGame) {
            if (gameSeat?.id) {
              const { error: gsUpdErr } = await supabase
                .from('commander_seats')
                .update({
                  status: 'occupied',
                  player_id: waitlistRow?.player_id || gameSeat.player_id || null,
                  player_name: holdPlayerName,
                  seated_at: nowIso,
                  away_since: null,
                })
                .eq('id', gameSeat.id);
              if (gsUpdErr) {
                console.warn('[Seat Hold Action] hold_arrived commander_seats update error:', gsUpdErr.message || gsUpdErr);
              }
            } else {
              const { error: gsInsErr } = await supabase
                .from('commander_seats')
                .insert({
                  game_id: targetGame.id,
                  seat_number: effectiveSeatNumber,
                  status: 'occupied',
                  player_id: waitlistRow?.player_id || null,
                  player_name: holdPlayerName,
                  seated_at: nowIso,
                });
              if (gsInsErr) {
                console.warn('[Seat Hold Action] hold_arrived commander_seats insert error:', gsInsErr.message || gsInsErr);
              }
            }
            await recountRunningGamePlayers(supabase, targetGame.id);
          }
        }

        await ensureActivePlayerSession(supabase, {
          venueId, playerId: waitlistRow?.player_id, playerName: holdPlayerName, incrementGames: true,
        });

        await logSeatHoldAudit(supabase, {
          venueId,
          staff,
          actorType,
          action: 'seat_hold_arrived',
          targetId: waitlistRow?.id || gameSeat?.id || `T${tableNumber}-S${effectiveSeatNumber}`,
          metadata: {
            table_number: tableNumber,
            seat_number: effectiveSeatNumber,
            waitlist_id: waitlistRow?.id || null,
            game_id: targetGame?.id || null,
            player_name: holdPlayerName,
            caller_access: caller.access,
          },
        });

        broadcastTableSync({
          venueId,
          tableNumber,
          reason: 'seat_hold_arrived',
          event_type: 'seat_hold_arrived',
        });

        return res.status(200).json({
          success: true,
          ok: true,
          arrived: true,
          action: 'hold_arrived',
          table_number: tableNumber,
          seat_number: effectiveSeatNumber,
          player_name: holdPlayerName,
          waitlist_id: waitlistRow?.id || null,
          seated_at: effectiveSeatedAt,
        });
      }

      // action === 'hold_release_expired'
      if (caller.access === 'device') {
        const expiresMs = holdExpiresAt ? Date.parse(holdExpiresAt) : NaN;
        if (!Number.isFinite(expiresMs) || expiresMs > nowMs) {
          return res.status(409).json({
            success: false,
            code: 'HOLD_NOT_EXPIRED',
            error: 'Seat Hold Has Not Expired Yet - Only Staff May Release Early',
            hold_expires_at: holdExpiresAt,
          });
        }
      }

      if (waitlistRow) {
        const rawNotes = typeof waitlistRow.notes === 'string' ? waitlistRow.notes : '';
        const strippedNotes = rawNotes.replace(SEAT_HOLD_TAG_GLOBAL_RE, '').replace(/\s+/g, ' ').trim();
        const nextNotes = releaseStatus === 'passed'
          ? (strippedNotes ? `${strippedNotes} [Hold Expired]` : '[Hold Expired]')
          : (strippedNotes || null);

        const { data: wlUpdated, error: wlErr } = await supabase
          .from('commander_waitlist')
          .update({
            status: releaseStatus,
            hold_expires_at: null,
            call_expires_at: null,
            notes: nextNotes,
          })
          .eq('id', waitlistRow.id)
          .eq('venue_id', venueId)
          .eq('status', 'called')
          .select('id');
        if (wlErr) {
          if (isWaitlistDeadlineOrChangedError(wlErr)) {
            return res.status(409).json({
              success: false,
              code: 'WAITLIST_CHANGED',
              error: {
                code: 'WAITLIST_CHANGED',
                message: 'This Waitlist Entry Changed Or Expired. Refresh The List.',
              },
            });
          }
          console.warn('[Seat Hold Action] hold_release_expired waitlist error:', wlErr.message || wlErr);
          return res.status(500).json({ success: false, error: 'Failed To Release Waitlist Hold' });
        }
        if (!Array.isArray(wlUpdated) || wlUpdated.length === 0) {
          return res.status(409).json({
            success: false,
            code: 'WAITLIST_CHANGED',
            error: 'Seat Hold Status Changed - Refresh And Try Again',
          });
        }
      }

      if (effectiveSeatNumber !== null && tableSeat && isTableSeatIncomingHeld) {
        const { error: tsRelErr } = await supabase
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
          .eq('seat_number', effectiveSeatNumber);
        if (tsRelErr) {
          console.warn('[Seat Hold Action] hold_release_expired table_seats error:', tsRelErr.message || tsRelErr);
          return res.status(500).json({ success: false, error: 'Failed To Release Table Seat' });
        }
      }

      if (gameSeat?.id && isGameSeatReserved) {
        const { error: gsRelErr } = await supabase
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
          .eq('id', gameSeat.id)
          .eq('status', 'reserved');
        if (gsRelErr) {
          console.warn('[Seat Hold Action] hold_release_expired commander_seats error:', gsRelErr.message || gsRelErr);
        } else if (gameSeat.game_id) {
          await recountRunningGamePlayers(supabase, gameSeat.game_id);
        }
      }

      await logSeatHoldAudit(supabase, {
        venueId,
        staff,
        actorType,
        action: 'seat_hold_released_expired',
        targetId: waitlistRow?.id || gameSeat?.id || `T${tableNumber}-S${effectiveSeatNumber ?? 'any'}`,
        metadata: {
          table_number: tableNumber,
          seat_number: effectiveSeatNumber,
          waitlist_id: waitlistRow?.id || null,
          waitlist_status: waitlistRow ? releaseStatus : null,
          player_name: holdPlayerName,
          hold_expires_at: holdExpiresAt,
          caller_access: caller.access,
        },
      });

      broadcastTableSync({
        venueId,
        tableNumber,
        reason: 'seat_hold_released',
        event_type: 'seat_hold_released',
      });

      return res.status(200).json({
        success: true,
        ok: true,
        released: true,
        action: 'hold_release_expired',
        table_number: tableNumber,
        seat_number: effectiveSeatNumber,
        player_name: holdPlayerName,
        waitlist_id: waitlistRow?.id || null,
        waitlist_status: waitlistRow ? releaseStatus : null,
        marked_no_show: releaseStatus === 'passed',
        hold_expires_at: holdExpiresAt,
      });
    }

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

      broadcastTableSync({
        venueId,
        tableNumber,
        reason: 'seat_hold_extended',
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

    // The seat is empty: the player's visit ends unless they sit elsewhere here.
    await closeDepartedPlayerSessions(supabase, {
      venueId,
      playerIds: [gameSeat?.player_id],
      memberIds: [session?.member_id, tableSeat?.member_id],
      nowIso,
    });

    await rerouteOpenServiceRequestsOnSeatMove(supabase, {
      venueId,
      moves: [{
        fromTableNumber: tableNumber,
        fromSeatNumber: seatNumber,
        toTableNumber: null,
        toSeatNumber: null,
        playerId: gameSeat?.player_id || null,
        memberId: session?.member_id || tableSeat?.member_id || null,
        playerName,
      }],
      reason: 'floor_seat_hold_pickup',
    });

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

    broadcastTableSync({
      venueId,
      tableNumber,
      reason: 'seat_hold_picked_up',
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
