import { floorTransaction } from '../../../src/lib/commander/floorOperationServer';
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
        .select('id, game_id, seat_number, player_id, player_name, status, seated_at, buyin_amount, created_at')
        .in('game_id', gameIds)
        .in('status', ['occupied', 'away', 'reserved'])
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
    if (tableIds.length) {
      const { data: tblSeats, error: tblSeatsErr } = await getSupabase()
        .from('commander_table_seats')
        .select('table_number, seat_number, player_name, seated_at, status')
        .eq('venue_id', venue_id)
        .in('table_number', Object.values(tablesMap).map(table => table.table_number))
        .neq('status', 'empty');
      if (tblSeatsErr) throw tblSeatsErr;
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
        player_count: new Set([...gameSeats, ...physSeats].filter(s => s.status === 'occupied' || s.status === 'away').map(s => Number(s.seat_number))).size,
        seats: gameSeats.filter(s => s.status === 'occupied'),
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

/** A waitlist row created by a seated player's table-change request. */
export function isTableChangeRequest(entry) {
  return /\[TC:/i.test(String(entry?.notes || ''));
}
