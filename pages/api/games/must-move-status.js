import { floorTransaction, floorRejection, floorStepKey, isFloorRequestId, invalidRequestId } from '../../../src/lib/commander/floorOperationServer';
/**
 * Must-Move Games Management API - Chain-Based
 * GET /api/commander/games/must-move-status?venue_id=X
 *   Read-only view of active games grouped by normalized type+stakes with explicit
 *   must-move chain relationships and open seat availability. Never mutates DB on GET.
 * POST /api/commander/games/must-move-status
 *   Move longest-seated (or specified) player from a feeder table to target table
 *   (specific open seat or auto-selected open seat), keeping commander_seats,
 *   commander_table_seats, commander_table_sessions, and commander_games in sync.
 * POST { action: 'move_chain', request_id, steps: [...] }
 *   Every pending move of one chain, reviewed together on the Must-Move page.
 *   Before any move, every step is compared with the room as it is now and a
 *   409 names every player or seat that changed. Each step then runs through
 *   the same transactional move with its reviewed snapshot, under a request ID
 *   derived from the chain's, so a retry replays finished steps.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, denyUnlessAnyPermission, SUPERVISOR_ROLES, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';

import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readMustMoveStatus, isTableChangeRequest } from '../../../src/lib/commander/mustMoveStatusRead';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../src/lib/commander/serviceRequestReroute';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/must-move-status');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function venueMismatch(staff, venueId) {
  if (!staff || staff === true) return true;
  if (staff.venue_id === undefined || staff.venue_id === null) return true;
  if (venueId === undefined || venueId === null) return true;
  return String(staff.venue_id) !== String(venueId);
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _g = await guardStaff(req, res); if (!_g) return;

    if (req.method === 'GET') return handleGet(req, res, _g);
    if (req.method === 'POST') return handlePost(req, res, _g);
    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });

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

async function handleGet(req, res, staff) {
  try {
    const venue_id = req.query.venue_id ?? staff.venue_id;
    if (!venue_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Is Required' }
      });
    }
    if (venueMismatch(staff, venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
      });
    }

    const data = await readMustMoveStatus(getSupabase(), venue_id, { alertsOnly: req.query.view === 'attention' });
    const answer = { success: true, data };
    return res.status(200).json(answer);
  } catch (err) {
    console.warn('Must-move status error:', err);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handlePost(req, res, staff) {
  try {
    const body = req.body || {};

    // Optional action: promote_main (swap which table in a group is Main)
    // 2026-12-10 route audit (CMD-F): both writes stopped at a staff session.
    // Promoting a main table is sent by the Must Move page only (supervisor
    // roles, the rule the other game writes use). Moving a must-move player
    // is also sent by the waitlist desk, so it answers Manage Waitlist or
    // Manage Games. Reading the status is unchanged.
    if (body.action === 'promote_main') {
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Promoting A Main Table')) return;
      const { new_main_game_id, old_main_game_id } = body;
      if (!new_main_game_id || !old_main_game_id) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'New Main Game ID And Old Main Game ID Are Required' }
        });
      }

      if (String(new_main_game_id) === String(old_main_game_id)) {
        return res.status(400).json({
          success: false,
          error: { code: 'ALREADY_MAIN', message: 'Selected Table Is Already The Main Game' }
        });
      }

      if (staff.venue_id === undefined || staff.venue_id === null) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
        });
      }

      return await floorTransaction(res, body.request_id, p_key => getSupabase().rpc('commander_floor_promote', {
        p_key, p_venue: staff.venue_id, p_change: { new_main_game_id, old_main_game_id },
      }));
    }

    if (body.action === 'move_chain') {
      if (denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Moving A Must-Move Chain')) return;
      return await handleChain(res, staff, body);
    }

    // Standard Move Player action
    if (denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Moving A Must-Move Player')) return;
    const {
      must_move_game_id,
      target_game_id,
      main_game_id,
      seat_id,
      source_seat_number,
      target_seat_number
    } = body;
    const actualTargetId = target_game_id || main_game_id;

    if (!must_move_game_id || !actualTargetId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Source Game ID And Target Game ID Are Required' }
      });
    }

    if (String(must_move_game_id) === String(actualTargetId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Source And Target Tables Cannot Be The Same' }
      });
    }

    // Fail-closed venue ownership check on both games
    if (staff.venue_id === undefined || staff.venue_id === null) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
      });
    }

    return await floorTransaction(res, body.request_id, p_key => getSupabase().rpc('commander_floor_move', { p_key,
      p_venue: staff.venue_id,
      p_move: {
        actor: staff.id, source: must_move_game_id, target: actualTargetId, seat_id: seat_id || null,
        source_seat_number: source_seat_number ?? null, target_seat_number: target_seat_number ?? null,
        ...(body.expected ? { expected: body.expected } : {}),
      },
    }), 200, async moved => {
      await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
        venueId: staff.venue_id,
        moves: [{
          fromTableNumber: moved?.from_table ?? null,
          fromSeatNumber: moved?.from_seat ?? source_seat_number ?? null,
          toTableNumber: moved?.to_table ?? null,
          toSeatNumber: moved?.to_seat ?? target_seat_number ?? null,
          playerId: body.expected?.player_id || null,
          playerName: moved?.player_name || body.expected?.player_name || null,
        }],
        reason: 'must_move_transfer',
      });
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Must-move transfer error:', err);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

const MAX_CHAIN_STEPS = 20;
const sameTime = (a, b) => (a == null && b == null) || (a != null && b != null && Date.parse(a) === Date.parse(b));

function chainSteps(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CHAIN_STEPS) return null;
  const steps = [];
  for (const step of raw) {
    const seatNumber = Number(step?.target_seat_number);
    if (!step?.source || !step.target || !step.seat_id || String(step.source) === String(step.target)
        || !Number.isInteger(seatNumber) || seatNumber < 1 || seatNumber > 10
        || !step.expected || typeof step.expected !== 'object') return null;
    steps.push({
      source: String(step.source), target: String(step.target), seat_id: String(step.seat_id), target_seat_number: seatNumber,
      expected: { seated_at: step.expected.seated_at ?? null, player_id: step.expected.player_id ?? null, player_name: step.expected.player_name ?? null },
    });
  }
  return steps;
}

/**
 * Compare every not-yet-finished step with the room now. Returns one line per
 * changed player or seat; the transactional move stays the final authority.
 */
export async function chainChanges(db, venueId, steps, finished) {
  const pending = steps.map((step, i) => ({ ...step, order: i + 1 })).filter((_, i) => !finished.has(i));
  if (!pending.length) return [];
  const gameIds = [...new Set(pending.flatMap(step => [step.source, step.target]))];
  const targetIds = [...new Set(pending.map(step => step.target))];
  const [games, seats, taken] = await Promise.all([
    db.from('commander_games').select('id, table_id, status, is_must_move, parent_game_id').eq('venue_id', venueId).in('id', gameIds),
    db.from('commander_seats').select('id, game_id, seat_number, player_id, player_name, status, seated_at').in('id', pending.map(step => step.seat_id)),
    db.from('commander_seats').select('game_id, seat_number, status').in('game_id', targetIds).neq('status', 'empty'),
  ]);
  if (games.error || seats.error || taken.error) throw games.error || seats.error || taken.error;
  const tableIds = [...new Set((games.data || []).map(game => game.table_id).filter(Boolean))];
  const tables = tableIds.length
    ? await db.from('commander_tables').select('id, table_number').eq('venue_id', venueId).in('id', tableIds)
    : { data: [] };
  if (tables.error) throw tables.error;
  const tableNumber = new Map((tables.data || []).map(table => [String(table.id), table.table_number]));
  const gameById = new Map((games.data || []).map(game => [String(game.id), { ...game, table_number: tableNumber.get(String(game.table_id)) ?? null }]));
  const seatById = new Map((seats.data || []).map(seat => [String(seat.id), seat]));
  const occupied = new Set((taken.data || []).map(seat => `${seat.game_id}:${Number(seat.seat_number)}`));
  // Also include occupied physical seats and live time sessions on target tables
  // so chain pre-checks match handleGet and commander_floor_move.
  const targetTableNumbers = [...new Set(targetIds.map(id => gameById.get(String(id))?.table_number).filter(n => n != null))];
  if (targetTableNumbers.length) {
    const gamesByTableNum = new Map();
    for (const id of targetIds) {
      const n = gameById.get(String(id))?.table_number;
      if (n != null) {
        if (!gamesByTableNum.has(n)) gamesByTableNum.set(n, []);
        gamesByTableNum.get(n).push(String(id));
      }
    }
    const [physRes, sessRes] = await Promise.all([
      db.from('commander_table_seats').select('table_number, seat_number, status')
        .eq('venue_id', venueId).in('table_number', targetTableNumbers).neq('status', 'empty'),
      db.from('commander_table_sessions').select('table_number, seat_number, status')
        .eq('venue_id', venueId).in('table_number', targetTableNumbers).in('status', ['active', 'paused', 'meal_break']),
    ]);
    if (physRes.error) throw physRes.error;
    if (sessRes.error) throw sessRes.error;
    for (const row of [...(physRes.data || []), ...(sessRes.data || [])]) {
      for (const gid of gamesByTableNum.get(row.table_number) || []) {
        occupied.add(`${gid}:${Number(row.seat_number)}`);
      }
    }
  }
  const live = game => game && ['waiting', 'running'].includes(game.status);
  const changes = [];
  for (const step of pending) {
    const source = gameById.get(step.source);
    const target = gameById.get(step.target);
    const name = step.expected.player_name || 'Player';
    const seat = seatById.get(step.seat_id);
    const fromTable = source?.table_number ?? '?';
    if (!live(source) || !live(target) || !source.is_must_move || String(source.parent_game_id) !== step.target) {
      changes.push({ order: step.order, player_name: name, table_number: fromTable,
        message: `Table ${fromTable} No Longer Feeds Table ${target?.table_number ?? '?'}` });
      continue;
    }
    if (!seat || String(seat.game_id) !== step.source || seat.status !== 'occupied') {
      changes.push({ order: step.order, player_name: name, table_number: fromTable,
        message: `${name} Is No Longer Seated At Table ${fromTable}` });
    } else if (seat.player_name !== step.expected.player_name || String(seat.player_id ?? '') !== String(step.expected.player_id ?? '')
        || !sameTime(seat.seated_at, step.expected.seated_at)) {
      changes.push({ order: step.order, player_name: name, table_number: fromTable, seat_number: seat.seat_number,
        message: `Table ${fromTable} Seat ${seat.seat_number} Changed` });
    } else {
      // The seat this player leaves opens for the next step down the chain.
      occupied.delete(`${step.source}:${Number(seat.seat_number)}`);
    }
    const slot = `${step.target}:${step.target_seat_number}`;
    if (occupied.has(slot)) {
      changes.push({ order: step.order, player_name: name, table_number: target.table_number, seat_number: step.target_seat_number,
        message: `Table ${target.table_number} Seat ${step.target_seat_number} Is No Longer Open` });
    }
    occupied.add(slot);
  }
  return changes;
}

async function handleChain(res, staff, body) {
  if (!isFloorRequestId(body.request_id)) return invalidRequestId(res);
  const steps = chainSteps(body.steps);
  if (!steps) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: `Review Between 1 And ${MAX_CHAIN_STEPS} Moves With A Player And An Open Seat Each` } });
  }
  if (staff.venue_id === undefined || staff.venue_id === null) {
    return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' } });
  }
  const db = getSupabase();
  const keys = steps.map((_, i) => floorStepKey(body.request_id, i));
  const { data: receipts, error: receiptsErr } = await db.from('commander_floor_operation_receipts')
    .select('request_id, result').eq('venue_id', staff.venue_id).in('request_id', keys);
  if (receiptsErr) throw receiptsErr;
  const receiptByKey = new Map((receipts || []).filter(row => row.result).map(row => [String(row.request_id).toLowerCase(), row.result]));
  const finished = new Set(keys.map((key, i) => (receiptByKey.has(key) ? i : -1)).filter(i => i >= 0));

  const changes = await chainChanges(db, staff.venue_id, steps, finished);
  if (changes.length) {
    const priorMoved = keys.filter((key, i) => finished.has(i)).map(key => receiptByKey.get(key));
    const message = priorMoved.length > 0
      ? `${priorMoved.length} Of ${steps.length} Moves Were Already Completed. The Remaining Chain Changed. Review The Updated Preview.`
      : 'The Chain Changed Since This Preview. Nothing Was Moved. Review The Updated Preview.';
    return res.status(409).json({
      success: false,
      error: { code: 'CHAIN_CHANGED', message },
      data: { changes, moved: priorMoved },
    });
  }

  const moved = [];
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const { data, error } = await db.rpc('commander_floor_move', { p_key: keys[i], p_venue: staff.venue_id, p_move: {
      actor: staff.id, source: step.source, target: step.target, seat_id: step.seat_id,
      source_seat_number: null, target_seat_number: step.target_seat_number, expected: step.expected,
    } });
    if (error) {
      if (moved.length > 0) {
        await rerouteOpenServiceRequestsOnSeatMove(db, {
          venueId: staff.venue_id,
          moves: moved.map((m) => ({
            fromTableNumber: m?.from_table ?? null,
            fromSeatNumber: m?.from_seat ?? null,
            toTableNumber: m?.to_table ?? null,
            toSeatNumber: m?.to_seat ?? null,
            playerName: m?.player_name || null,
          })),
          reason: 'must_move_chain',
        });
      }
      const rejected = floorRejection(error);
      if (!rejected) throw error;
      return res.status(rejected.status).json({
        success: false,
        error: { code: rejected.error.code, message: `${moved.length} Of ${steps.length} Moves Done. ${rejected.error.message}` },
        data: { moved, failed_step: i + 1,
          changes: [{ order: i + 1, player_name: step.expected.player_name || 'Player', message: rejected.error.message }] },
      });
    }
    moved.push(data);
  }
  await rerouteOpenServiceRequestsOnSeatMove(db, {
    venueId: staff.venue_id,
    moves: moved.map((m) => ({
      fromTableNumber: m?.from_table ?? null,
      fromSeatNumber: m?.from_seat ?? null,
      toTableNumber: m?.to_table ?? null,
      toSeatNumber: m?.to_seat ?? null,
      playerName: m?.player_name || null,
    })),
    reason: 'must_move_chain',
  });
  return res.status(200).json({
    success: true,
    data: { moved, message: `${moved.length} Player${moved.length === 1 ? '' : 's'} Moved Up The Chain` },
  });
}

export { isTableChangeRequest };

// The combined Needs Attention read (pages/api/floor/attention.js) reuses this
// read after its own staff check, so both answers come from one place.
export { handleGet as readMustMoveStatusForStaff };
