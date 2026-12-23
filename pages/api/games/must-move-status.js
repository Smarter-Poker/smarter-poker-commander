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

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/must-move-status');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normalizeStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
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

    // 1. Get all active games (read-only)
    const { data: games, error } = await getSupabase()
      .from('commander_games')
      .select('id, game_type, stakes, status, table_id, is_must_move, parent_game_id, current_players, max_players, created_at, dealer_staff_id')
      .eq('venue_id', venue_id)
      .in('status', ['waiting', 'running'])
      .order('created_at', { ascending: true });

    if (error) throw error;

    const activeGames = games || [];
    const alertsOnly = req.query.view === 'attention';
    if (alertsOnly && !activeGames.some(game => game.is_must_move && game.parent_game_id)) {
      return res.status(200).json({ success: true, data: { move_alerts: [] } });
    }

    // 2. Get table info
    const tableIds = [...new Set(activeGames.filter(g => g.table_id).map(g => g.table_id))];
    const tablesMap = {};
    if (tableIds.length > 0) {
      const { data: tables, error: tablesErr } = await getSupabase()
        .from('commander_tables')
        .select('id, table_number, table_name, max_seats')
        .eq('venue_id', venue_id)
        .in('id', tableIds);
      if (tablesErr) throw tablesErr;
      (tables || []).forEach(t => { tablesMap[t.id] = t; });
    }

    // 3. Get occupied seats from commander_seats (FIFO ordered by seated_at ASC)
    const gameIds = activeGames.map(g => g.id);
    const seatsMap = {};
    if (gameIds.length > 0) {
      const { data: seats, error: seatsErr } = await getSupabase()
        .from('commander_seats')
        .select('id, game_id, seat_number, player_id, player_name, status, seated_at, buyin_amount, created_at, session_id')
        .in('game_id', gameIds)
        .in('status', ['occupied', 'away', 'reserved'])
        .order('seated_at', { ascending: true, nullsFirst: false })
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });
      if (seatsErr) throw seatsErr;

      (seats || []).forEach(s => {
        if (!seatsMap[s.game_id]) seatsMap[s.game_id] = [];
        seatsMap[s.game_id].push(s);
      });
    }

    // Also inspect commander_table_seats so open-seat detection reflects physical table occupancy too
    const tableSeatsByNum = {};
    const sessionsByNum = {};
    const dealerByNum = {};
    const tableNumbers = Object.values(tablesMap).map(table => table.table_number);
    if (tableNumbers.length) {
      const [physical, sessions, dealing] = await Promise.all([
        getSupabase().from('commander_table_seats')
          .select('table_number, seat_number, member_id, player_name, seated_at, status')
          .eq('venue_id', venue_id).in('table_number', tableNumbers).neq('status', 'empty'),
        getSupabase().from('commander_table_sessions')
          .select('id, table_number, seat_number, member_id, player_name')
          .eq('venue_id', venue_id).in('table_number', tableNumbers).in('status', ['active', 'paused', 'meal_break']),
        // Who is in the box at each table, for the desk's table view. The view still opens without it.
        alertsOnly ? { data: [] } : getSupabase().from('commander_dealer_rotations')
          .select('table_number, dealer_name, started_at')
          .eq('venue_id', venue_id).in('table_number', tableNumbers).is('ended_at', null),
      ]);
      if (physical.error || sessions.error) throw physical.error || sessions.error;
      if (dealing.error) console.warn('[must-move-status] dealer lookup failed:', dealing.error.message || dealing.error);
      for (const row of dealing.data || []) {
        const held = dealerByNum[row.table_number];
        if (!held || Date.parse(row.started_at) > Date.parse(held.since)) dealerByNum[row.table_number] = { name: row.dealer_name || null, since: row.started_at || null };
      }
      for (const session of sessions.data || []) {
        if (session.seat_number != null) (sessionsByNum[session.table_number] ||= []).push(session);
      }
      const tblSeats = physical.data;
      (tblSeats || []).forEach(ts => {
        if (!tableSeatsByNum[ts.table_number]) tableSeatsByNum[ts.table_number] = [];
        tableSeatsByNum[ts.table_number].push(ts);
      });
    }

    // 4. Waitlist counts per normalized game_type + stakes
    const waitlistCounts = {};
    if (!alertsOnly) {
      const { data: wlEntries, error: wlEntriesErr } = await getSupabase()
        .from('commander_waitlist')
        .select('game_type, stakes, notes')
        .eq('venue_id', venue_id)
        .in('status', ['waiting', 'called']);
      if (wlEntriesErr) throw wlEntriesErr;
      // A table-change request ([TC:...]) is a player who already holds a seat
      // in this game; they are not waiting to be called into it (QA wave 2 A25).
      (wlEntries || []).filter(w => !isTableChangeRequest(w)).forEach(w => {
        const key = `${(w.game_type || '').toLowerCase()}|${normalizeStakes(w.stakes)}`;
        waitlistCounts[key] = (waitlistCounts[key] || 0) + 1;
      });
    }

    // 5. Enrich games with seats, open_seats, and table info
    const activeGameIds = new Set(activeGames.map(g => g.id));
    const enriched = activeGames.map(g => {
      const tableInfo = tablesMap[g.table_id] || null;
      const tableNum = tableInfo?.table_number ?? null;
      const maxSeats = Math.min(tableInfo?.max_seats || 10, g.max_players || 9, 10);
      const gameSeats = seatsMap[g.id] || [];
      const physSeats = tableNum !== null ? (tableSeatsByNum[tableNum] || []) : [];

      const sessions = sessionsByNum[tableNum] || [];
      const normalizeName = name => name == null ? null : name.trim().toLowerCase();
      const movableSeats = tableInfo ? gameSeats.filter(seat => {
        if (seat.status !== 'occupied') return false;
        const physical = physSeats.find(row => row.seat_number === seat.seat_number);
        if (physical && (physical.status !== 'occupied' || (physical.player_name != null &&
            normalizeName(physical.player_name) !== normalizeName(seat.player_name)))) return false;
        const atSeat = sessions.filter(row => row.seat_number === seat.seat_number);
        const session = atSeat[0];
        if (atSeat.length > 1 || (seat.session_id && seat.session_id !== session?.id)) return false;
        if (!session) return true;
        if (physical?.member_id && session.member_id && physical.member_id !== session.member_id) return false;
        if (session.player_name != null) return normalizeName(session.player_name) === normalizeName(seat.player_name);
        return Boolean(seat.session_id || (physical?.member_id && physical.member_id === session.member_id));
      }) : [];
      const occupiedNums = new Set(sessions.map(row => Number(row.seat_number)));
      gameSeats.forEach(s => occupiedNums.add(Number(s.seat_number)));
      physSeats.forEach(s => occupiedNums.add(Number(s.seat_number)));

      const openSeats = [];
      for (let i = 1; tableInfo && i <= maxSeats; i++) {
        if (!occupiedNums.has(i)) openSeats.push(i);
      }

      // Defensive read-only orphan handling (never mutates DB during GET!)
      const hasValidParent = !!(g.is_must_move && g.parent_game_id && activeGameIds.has(g.parent_game_id));

      return {
        ...g,
        is_must_move: hasValidParent,
        parent_game_id: hasValidParent ? g.parent_game_id : null,
        table_number: tableNum,
        table_name: tableInfo?.table_name || null,
        max_seats: maxSeats,
        player_count: new Set([...gameSeats, ...physSeats].filter(s => s.status === 'occupied' || s.status === 'away').concat(sessions).map(s => Number(s.seat_number))).size,
        seats: movableSeats,
        // Everyone at the table, in seat order, for the desk's table view; `movable` is the same test `seats` passed.
        all_seats: alertsOnly ? undefined : gameSeats.slice().sort((a, b) => Number(a.seat_number) - Number(b.seat_number))
          .map(seat => ({ id: seat.id, seat_number: seat.seat_number, player_id: seat.player_id, player_name: seat.player_name,
            status: seat.status, seated_at: seat.seated_at, movable: movableSeats.includes(seat) })),
        dealer: tableNum !== null ? (dealerByNum[tableNum] || null) : null,
        open_seats: openSeats
      };
    });

    // 6. Group by normalized game_type + stakes (fixes "$1/$3" vs "1/3" mismatch)
    const groups = {};
    enriched.forEach(g => {
      const normType = (g.game_type || '').toLowerCase();
      const normStakes = normalizeStakes(g.stakes);
      const key = `${normType}|${normStakes}`;
      if (!groups[key]) {
        groups[key] = {
          key,
          game_type: g.game_type,
          stakes: g.stakes,
          all: []
        };
      }
      groups[key].all.push(g);
    });

    const candidates = Object.values(groups).filter(g => g.all.length >= 2);
    const moveAlerts = [];

    // 7. Build explicit chain WITHOUT mutating DB (P0-27 fix: Unlink stays unlinked!)
    for (const group of candidates) {
      group.all.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

      // Main game: prefer a non-must-move game that has feeders pointing to it, else oldest non-must-move, else oldest
      const pointedIds = new Set(
        group.all.filter(g => g.is_must_move && g.parent_game_id).map(g => String(g.parent_game_id))
      );
      group.main =
        group.all.find(g => !g.is_must_move && pointedIds.has(String(g.id))) ||
        group.all.find(g => !g.is_must_move) ||
        group.all[0];

      group.main.chain_position = 0;
      group.main.move_target_game_id = null;
      group.main.move_target_table_number = null;

      // Walk explicit parent_game_id links outward from main
      const byId = new Map(group.all.map(g => [String(g.id), g]));
      const chain = [group.main];
      const inChain = new Set([String(group.main.id)]);

      let added = true;
      while (added) {
        added = false;
        const nextLevel = group.all
          .filter(g => !inChain.has(String(g.id)) && g.is_must_move && g.parent_game_id && inChain.has(String(g.parent_game_id)))
          .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

        for (const feeder of nextLevel) {
          const targetGame = byId.get(String(feeder.parent_game_id));
          feeder.chain_position = chain.length;
          feeder.move_target_game_id = targetGame?.id || null;
          feeder.move_target_table_number = targetGame?.table_number ?? null;
          chain.push(feeder);
          inChain.add(String(feeder.id));
          added = true;

          // Surface move-ready alert when feeder has players & target has open seats
          if (targetGame && feeder.seats.length > 0 && targetGame.open_seats.length > 0) {
            const nextPlayer = feeder.seats[0];
            moveAlerts.push({
              game_type: group.game_type,
              stakes: group.stakes,
              must_move_game_id: feeder.id,
              target_game_id: targetGame.id,
              from_table: feeder.table_number,
              to_table: targetGame.table_number,
              seat: nextPlayer,
              player_name: nextPlayer.player_name || 'Unknown',
              from_seat: nextPlayer.seat_number,
              suggested_seat: targetGame.open_seats[0],
              open_seats: targetGame.open_seats
            });
          }
        }
      }

      // Any remaining games in this group are explicitly UNLINKED (not auto-relinked!)
      const unlinked = group.all
        .filter(g => !inChain.has(String(g.id)))
        .map(g => ({
          ...g,
          is_must_move: false,
          parent_game_id: null,
          chain_position: null,
          move_target_game_id: null,
          move_target_table_number: null
        }));

      group.chain = chain;
      group.unlinked = unlinked;
      group.waitlist_count = waitlistCounts[group.key] || 0;
    }

    // Feeders of one table share a single line: the player seated longest is named first.
    const seatedTime = alert => { const at = Date.parse(alert.seat?.seated_at || ''); return Number.isFinite(at) ? at : Infinity; };
    const firstForTarget = new Map();
    moveAlerts.forEach((alert, index) => { if (!firstForTarget.has(alert.target_game_id)) firstForTarget.set(alert.target_game_id, index); });
    moveAlerts.sort((a, b) => firstForTarget.get(a.target_game_id) - firstForTarget.get(b.target_game_id) || seatedTime(a) - seatedTime(b));

    if (alertsOnly) return res.status(200).json({ success: true, data: { move_alerts: moveAlerts } });
    const singles = Object.values(groups).filter(g => g.all.length === 1);

    return res.status(200).json({
      success: true,
      data: {
        must_move_groups: candidates,
        single_games: singles.map(g => g.all[0]),
        move_alerts: moveAlerts,
        total_active: enriched.length
      }
    });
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
    }));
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
  return res.status(200).json({
    success: true,
    data: { moved, message: `${moved.length} Player${moved.length === 1 ? '' : 's'} Moved Up The Chain` },
  });
}

/** A waitlist row created by a seated player's table-change request. */
export function isTableChangeRequest(entry) {
  return /\[TC:/i.test(String(entry?.notes || ''));
}

// The combined Needs Attention read (pages/api/floor/attention.js) reuses this
// read after its own staff check, so both answers come from one place.
export { handleGet as readMustMoveStatusForStaff };
