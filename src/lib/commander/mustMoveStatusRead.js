/**
 * The must-move read: active games grouped by game and stakes, their explicit
 * feeder chains, open seats, movable players and the moves that are ready.
 * Read-only. GET /api/commander/games/must-move-status, the Needs Attention
 * feed, the room TV waiting-list board and the dealer tablet all read the
 * room from here, so a feeder line is the same line on every screen.
 */
import { nextFeederMoves } from './waitlistMerge';

function normalizeStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

/** A waitlist row created by a seated player's table-change request. */
export function isTableChangeRequest(entry) {
  return /\[TC:/i.test(String(entry?.notes || ''));
}

/**
 * @param db service-role client
 * @param venue_id the room
 * @param {{ alertsOnly?: boolean }} options alertsOnly answers { move_alerts } without the waiting counts
 */
export async function readMustMoveStatus(db, venue_id, { alertsOnly = false } = {}) {
  // 1. Get all active games (read-only)
  const { data: games, error } = await db
    .from('commander_games')
    .select('id, game_type, stakes, status, table_id, is_must_move, parent_game_id, current_players, max_players, created_at, dealer_staff_id')
    .eq('venue_id', venue_id)
    .in('status', ['waiting', 'running'])
    .order('created_at', { ascending: true });

  if (error) throw error;

  const activeGames = games || [];
  if (alertsOnly && !activeGames.some(game => game.is_must_move && game.parent_game_id)) {
    return { move_alerts: [] };
  }

  // 2. Get table info
  const tableIds = [...new Set(activeGames.filter(g => g.table_id).map(g => g.table_id))];
  const tablesMap = {};
  if (tableIds.length > 0) {
    const { data: tables, error: tablesErr } = await db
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
    const { data: seats, error: seatsErr } = await db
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
      db.from('commander_table_seats')
        .select('table_number, seat_number, member_id, player_name, seated_at, status')
        .eq('venue_id', venue_id).in('table_number', tableNumbers).neq('status', 'empty'),
      db.from('commander_table_sessions')
        .select('id, table_number, seat_number, member_id, player_name')
        .eq('venue_id', venue_id).in('table_number', tableNumbers).in('status', ['active', 'paused', 'meal_break']),
      // Who is in the box at each table, for the desk's table view. The view still opens without it.
      alertsOnly ? { data: [] } : db.from('commander_dealer_rotations')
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
    const { data: wlEntries, error: wlEntriesErr } = await db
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
    // One alert per open seat of a table that feeders move to. Feeders of one table share a single line, so the
    // player seated longest is named first and nobody is named for a seat that another player is due.
    for (const move of nextFeederMoves(chain)) {
      moveAlerts.push({
        game_type: group.game_type,
        stakes: group.stakes,
        must_move_game_id: move.game.id,
        target_game_id: move.target.id,
        from_table: move.game.table_number,
        to_table: move.target.table_number,
        seat: move.seat,
        player_name: move.seat.player_name || 'Unknown',
        from_seat: move.seat.seat_number,
        suggested_seat: move.to_seat,
        open_seats: move.target.open_seats
      });
    }
    group.unlinked = unlinked;
    group.waitlist_count = waitlistCounts[group.key] || 0;
  }

  if (alertsOnly) return { move_alerts: moveAlerts };
  const singles = Object.values(groups).filter(g => g.all.length === 1);

  return {
    must_move_groups: candidates,
    single_games: singles.map(g => g.all[0]),
    move_alerts: moveAlerts,
    total_active: enriched.length
  };
}
