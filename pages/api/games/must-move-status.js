/**
 * Must-Move Games Management API - Chain-Based
 * GET /api/commander/games/must-move-status?venue_id=X
 *   Read-only view of active games grouped by normalized type+stakes with explicit
 *   must-move chain relationships and open seat availability. Never mutates DB on GET.
 * POST /api/commander/games/must-move-status
 *   Move longest-seated (or specified) player from a feeder table to target table
 *   (specific open seat or auto-selected open seat), keeping commander_seats,
 *   commander_table_seats, commander_table_sessions, and commander_games in sync.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, denyUnlessAnyPermission, SUPERVISOR_ROLES, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { logAction } from '../../../src/lib/commander/audit';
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

    // 2. Get table info
    const tableIds = [...new Set(activeGames.filter(g => g.table_id).map(g => g.table_id))];
    const tablesMap = {};
    if (tableIds.length > 0) {
      const { data: tables, error: tablesErr } = await getSupabase()
        .from('commander_tables')
        .select('id, table_number, table_name, max_seats')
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
        .select('id, game_id, seat_number, player_id, player_name, status, seated_at, buyin_amount, created_at')
        .in('game_id', gameIds)
        .eq('status', 'occupied')
        .order('seated_at', { ascending: true, nullsFirst: false })
        .order('created_at', { ascending: true });
      if (seatsErr) throw seatsErr;

      (seats || []).forEach(s => {
        if (!seatsMap[s.game_id]) seatsMap[s.game_id] = [];
        seatsMap[s.game_id].push(s);
      });
    }

    // Also inspect commander_table_seats so open-seat detection reflects physical table occupancy too
    const tableSeatsByNum = {};
    try {
      const { data: tblSeats, error: tblSeatsErr } = await getSupabase()
        .from('commander_table_seats')
        .select('table_number, seat_number, player_name, seated_at, status')
        .eq('venue_id', venue_id)
        .eq('status', 'occupied')
        .limit(5000);
      if (tblSeatsErr) console.error('[games/must-move-status] table seats lookup failed:', tblSeatsErr.message || tblSeatsErr);
      (tblSeats || []).forEach(ts => {
        if (!tableSeatsByNum[ts.table_number]) tableSeatsByNum[ts.table_number] = [];
        tableSeatsByNum[ts.table_number].push(ts);
      });
    } catch { /* non-critical */ }

    // 4. Waitlist counts per normalized game_type + stakes
    const waitlistCounts = {};
    try {
      const { data: wlEntries, error: wlEntriesErr } = await getSupabase()
        .from('commander_waitlist')
        .select('game_type, stakes, notes')
        .eq('venue_id', venue_id)
        .in('status', ['waiting', 'called']);
      if (wlEntriesErr) console.error('[games/must-move-status] waitlist lookup failed:', wlEntriesErr.message || wlEntriesErr);
      // A table-change request ([TC:...]) is a player who already holds a seat
      // in this game; they are not waiting to be called into it (QA wave 2 A25).
      (wlEntries || []).filter(w => !isTableChangeRequest(w)).forEach(w => {
        const key = `${(w.game_type || '').toLowerCase()}|${normalizeStakes(w.stakes)}`;
        waitlistCounts[key] = (waitlistCounts[key] || 0) + 1;
      });
    } catch { /* non-critical */ }

    // 5. Enrich games with seats, open_seats, and table info
    const activeGameIds = new Set(activeGames.map(g => g.id));
    const enriched = activeGames.map(g => {
      const tableInfo = tablesMap[g.table_id] || null;
      const tableNum = tableInfo?.table_number ?? null;
      const maxSeats = tableInfo?.max_seats || g.max_players || 9;
      const gameSeats = seatsMap[g.id] || [];
      const physSeats = tableNum !== null ? (tableSeatsByNum[tableNum] || []) : [];

      const occupiedNums = new Set();
      gameSeats.forEach(s => occupiedNums.add(Number(s.seat_number)));
      physSeats.forEach(s => occupiedNums.add(Number(s.seat_number)));

      const openSeats = [];
      for (let i = 1; i <= maxSeats; i++) {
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
        player_count: Math.max(gameSeats.length, occupiedNums.size),
        seats: gameSeats,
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

      const { data: scopedGames, error: scopeErr } = await getSupabase()
        .from('commander_games')
        .select('id, venue_id')
        .eq('venue_id', staff.venue_id)
        .in('id', [new_main_game_id, old_main_game_id]);

      if (scopeErr) {
        console.warn('Must-move promote_main lookup error:', scopeErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Games' }
        });
      }

      if ((scopedGames || []).length !== 2) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
        });
      }

      // 1. Unlink new main
      const { error: newMainErr } = await getSupabase()
        .from('commander_games')
        .update({ is_must_move: false, parent_game_id: null })
        .eq('id', new_main_game_id)
        .eq('venue_id', staff.venue_id);

      if (newMainErr) {
        console.warn('Must-move promote_main newMain update error:', newMainErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Promote New Main Table' }
        });
      }

      // 2. Link old main -> new main
      const { error: oldMainErr } = await getSupabase()
        .from('commander_games')
        .update({ is_must_move: true, parent_game_id: new_main_game_id })
        .eq('id', old_main_game_id)
        .eq('venue_id', staff.venue_id);

      if (oldMainErr) {
        console.warn('Must-move promote_main oldMain update error:', oldMainErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Link Previous Main Table As Feeder' }
        });
      }

      // 3. Re-point all sibling feeders that previously fed old_main_game_id -> new_main_game_id
      const { error: repointErr } = await getSupabase()
        .from('commander_games')
        .update({ parent_game_id: new_main_game_id })
        .eq('venue_id', staff.venue_id)
        .eq('parent_game_id', old_main_game_id)
        .neq('id', new_main_game_id)
        .in('status', ['waiting', 'running']);

      if (repointErr) {
        console.warn('Must-move promote_main feeder repoint error:', repointErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Re-Point Feeder Tables To New Main' }
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          new_main_game_id,
          old_main_game_id,
          message: 'Main Table Promoted Successfully'
        }
      });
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

    const { data: scopedGames, error: scopedGamesErr } = await getSupabase()
      .from('commander_games')
      .select('id, venue_id, table_id, status, current_players, max_players')
      .eq('venue_id', staff.venue_id)
      .in('id', [must_move_game_id, actualTargetId]);
    if (scopedGamesErr) throw scopedGamesErr;

    if ((scopedGames || []).length !== 2) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
      });
    }

    const mmGame = scopedGames.find(g => String(g.id) === String(must_move_game_id));
    const targetGame = scopedGames.find(g => String(g.id) === String(actualTargetId));

    // Fetch occupied seats on the must-move game (FIFO ordered)
    const { data: seats, error: seatsErr } = await getSupabase()
      .from('commander_seats')
      .select('id, game_id, seat_number, player_id, player_name, buyin_amount, seated_at, created_at')
      .eq('game_id', must_move_game_id)
      .eq('status', 'occupied')
      .order('seated_at', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: true });
    if (seatsErr) throw seatsErr;

    if (!seats || seats.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'NO_PLAYERS', message: 'No Players At Must-Move Table' }
      });
    }

    // Pick specific player if requested, otherwise oldest-seated player (index 0)
    let playerToMove = seats[0];
    if (seat_id) {
      const matched = seats.find(s => String(s.id) === String(seat_id));
      if (!matched) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Selected Player Seat Not Found' }
        });
      }
      playerToMove = matched;
    } else if (source_seat_number !== undefined && source_seat_number !== null) {
      const matched = seats.find(s => Number(s.seat_number) === parseInt(source_seat_number, 10));
      if (!matched) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Selected Player Seat Not Found' }
        });
      }
      playerToMove = matched;
    }

    // Fetch source & target physical tables
    const [{ data: targetTable, error: targetTableErr }, { data: mmTable, error: mmTableErr }] = await Promise.all([
      getSupabase()
        .from('commander_tables')
        .select('id, table_number, max_seats')
        .eq('id', targetGame.table_id)
        .maybeSingle(),
      getSupabase()
        .from('commander_tables')
        .select('id, table_number, max_seats')
        .eq('id', mmGame.table_id)
        .maybeSingle()
    ]);
    if (targetTableErr) throw targetTableErr;
    if (mmTableErr) throw mmTableErr;

    if (!targetTable) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Target Table Not Found' }
      });
    }

    const fromTable = mmTable?.table_number ?? null;
    const toTable = targetTable.table_number;
    const maxSeats = targetTable.max_seats || targetGame.max_players || 9;

    // Determine occupied seats at target across BOTH commander_seats and commander_table_seats
    const [{ data: targetSeats, error: targetSeatsErr }, { data: targetTableSeats, error: targetTableSeatsErr }] = await Promise.all([
      getSupabase()
        .from('commander_seats')
        .select('seat_number')
        .eq('game_id', actualTargetId)
        .eq('status', 'occupied'),
      getSupabase()
        .from('commander_table_seats')
        .select('seat_number')
        .eq('venue_id', staff.venue_id)
        .eq('table_number', toTable)
        .eq('status', 'occupied')
    ]);
    if (targetSeatsErr) throw targetSeatsErr;
    if (targetTableSeatsErr) throw targetTableSeatsErr;

    const occupiedSeats = new Set();
    (targetSeats || []).forEach(s => occupiedSeats.add(Number(s.seat_number)));
    (targetTableSeats || []).forEach(s => occupiedSeats.add(Number(s.seat_number)));

    let openSeat = null;
    if (target_seat_number !== undefined && target_seat_number !== null && target_seat_number !== '') {
      const requestedSeat = parseInt(target_seat_number, 10);
      if (!Number.isInteger(requestedSeat) || requestedSeat < 1 || requestedSeat > maxSeats) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_SEAT', message: `Seat Must Be Between 1 And ${maxSeats}` }
        });
      }
      if (occupiedSeats.has(requestedSeat)) {
        return res.status(409).json({
          success: false,
          error: { code: 'SEAT_TAKEN', message: `Seat ${requestedSeat} At Table ${toTable} Is Already Occupied` }
        });
      }
      openSeat = requestedSeat;
    } else {
      for (let i = 1; i <= maxSeats; i++) {
        if (!occupiedSeats.has(i)) { openSeat = i; break; }
      }
    }

    if (openSeat === null) {
      return res.status(400).json({
        success: false,
        error: { code: 'TABLE_FULL', message: 'No Open Seats At Target Table' }
      });
    }

    const now = new Date().toISOString();

    // 1. P0-26 FIX: Use .upsert() with onConflict: 'game_id,seat_number' so pre-created
    //    'empty' seat rows from POST /api/games do NOT collide with a 500 unique-key error!
    const { error: upsertError } = await getSupabase()
      .from('commander_seats')
      .upsert({
        game_id: actualTargetId,
        seat_number: openSeat,
        player_id: playerToMove.player_id || null,
        player_name: playerToMove.player_name || 'Player',
        buyin_amount: playerToMove.buyin_amount || null,
        status: 'occupied',
        seated_at: now
      }, { onConflict: 'game_id,seat_number' });

    if (upsertError) {
      console.warn('Must-move upsert error:', upsertError);
      return res.status(500).json({
        success: false,
        error: { code: 'SEAT_WRITE_FAILED', message: 'Failed To Seat Player At Target Table' }
      });
    }

    // 2. Vacate source seat in commander_seats (check error & roll back target if vacate fails so player is never duplicated!)
    const { error: vacateError } = await getSupabase()
      .from('commander_seats')
      .update({
        status: 'empty',
        player_id: null,
        player_name: null,
        buyin_amount: null,
        seated_at: null
      })
      .eq('id', playerToMove.id);

    if (vacateError) {
      console.warn('Must-move vacate error, rolling back target seat:', vacateError);
      const { error: rbTargetErr } = await getSupabase()
        .from('commander_seats')
        .update({
          status: 'empty',
          player_id: null,
          player_name: null,
          buyin_amount: null,
          seated_at: null
        })
        .eq('game_id', actualTargetId)
        .eq('seat_number', openSeat);
      if (rbTargetErr) console.warn('Must-move rollback target seat error:', rbTargetErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SEAT_VACATE_FAILED', message: 'Failed To Vacate Source Seat During Move' }
      });
    }

    // 3. Sync commander_table_seats (vacate source, occupy target) — explicitly inspect { error }
    if (fromTable !== null) {
      const { error: tsVacateErr } = await getSupabase()
        .from('commander_table_seats')
        .update({ status: 'empty', player_name: null, member_id: null, seated_at: null })
        .eq('venue_id', staff.venue_id)
        .eq('table_number', fromTable)
        .eq('seat_number', playerToMove.seat_number);
      if (tsVacateErr) {
        console.warn('Must-move commander_table_seats vacate warning:', tsVacateErr?.message || tsVacateErr);
      }
    }

    const { error: tsUpsertErr } = await getSupabase()
      .from('commander_table_seats')
      .upsert({
        venue_id: staff.venue_id,
        table_number: toTable,
        seat_number: openSeat,
        status: 'occupied',
        player_name: playerToMove.player_name || 'Player',
        seated_at: now
      }, { onConflict: 'venue_id,table_number,seat_number' });
    if (tsUpsertErr) {
      console.warn('Must-move commander_table_seats upsert warning:', tsUpsertErr?.message || tsUpsertErr);
    }

    // 4. Migrate any active/paused/meal_break commander_table_sessions row so player's timer moves with them
    if (fromTable !== null) {
      const { error: sessErr } = await getSupabase()
        .from('commander_table_sessions')
        .update({
          table_number: toTable,
          seat_number: openSeat,
          updated_at: now
        })
        .eq('venue_id', staff.venue_id)
        .eq('table_number', fromTable)
        .eq('seat_number', playerToMove.seat_number)
        .in('status', ['active', 'paused', 'meal_break']);
      if (sessErr) {
        console.warn('Must-move session migration warning:', sessErr?.message || sessErr);
      }
    }

    // 5. Recompute actual player counts for both games
    const [{ count: sourceCount, error: srcCountErr }, { count: targetCount, error: tgtCountErr }] = await Promise.all([
      getSupabase()
        .from('commander_seats')
        .select('id', { count: 'exact', head: true })
        .eq('game_id', must_move_game_id)
        .eq('status', 'occupied'),
      getSupabase()
        .from('commander_seats')
        .select('id', { count: 'exact', head: true })
        .eq('game_id', actualTargetId)
        .eq('status', 'occupied')
    ]);
    if (srcCountErr) console.warn('Must-move source count warning:', srcCountErr?.message || srcCountErr);
    if (tgtCountErr) console.warn('Must-move target count warning:', tgtCountErr?.message || tgtCountErr);

    const nextSourceCount = typeof sourceCount === 'number' ? sourceCount : Math.max(0, (mmGame.current_players || 1) - 1);
    const nextTargetCount = typeof targetCount === 'number' ? targetCount : (targetGame.current_players || 0) + 1;

    const targetGameUpdate = { current_players: nextTargetCount };
    if (targetGame.status === 'waiting') {
      targetGameUpdate.status = 'running';
      targetGameUpdate.started_at = now;
    }

    const [{ error: srcGameUpdErr }, { error: tgtGameUpdErr }] = await Promise.all([
      getSupabase()
        .from('commander_games')
        .update({ current_players: nextSourceCount })
        .eq('id', must_move_game_id),
      getSupabase()
        .from('commander_games')
        .update(targetGameUpdate)
        .eq('id', actualTargetId)
    ]);
    if (srcGameUpdErr) console.warn('Must-move source game update warning:', srcGameUpdErr?.message || srcGameUpdErr);
    if (tgtGameUpdErr) console.warn('Must-move target game update warning:', tgtGameUpdErr?.message || tgtGameUpdErr);

    // Audit log (non-blocking)
    try {
      await logAction({ action: 'must_move_transfer', category: 'games' }, {
        venueId: staff.venue_id,
        staffId: staff.id,
        targetId: actualTargetId,
        targetType: 'commander_games',
        targetName: playerToMove.player_name || 'Player',
        metadata: {
          from_game_id: must_move_game_id,
          to_game_id: actualTargetId,
          from_table: fromTable,
          from_seat: playerToMove.seat_number,
          to_table: toTable,
          to_seat: openSeat
        },
        req
      });
    } catch { /* audit non-blocking */ }

    return res.status(200).json({
      success: true,
      data: {
        player_name: playerToMove.player_name,
        from_table: fromTable ?? '?',
        from_seat: playerToMove.seat_number,
        to_table: toTable,
        to_seat: openSeat,
        source_players: nextSourceCount,
        target_players: nextTargetCount,
        message: `${playerToMove.player_name || 'Player'} Moved From Table ${fromTable ?? '?'} To Table ${toTable} Seat ${openSeat}`
      }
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

/** A waitlist row created by a seated player's table-change request. */
export function isTableChangeRequest(entry) {
  return /\[TC:/i.test(String(entry?.notes || ''));
}
