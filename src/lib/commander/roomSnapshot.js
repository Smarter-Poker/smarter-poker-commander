/**
 * Close Day undo.
 *
 * Force-closing the room closes every game, frees every table, empties every
 * seat and clears the waitlist. "Reopen Room" only flipped the room back to
 * open: a Close Day pressed by mistake at 9pm left a full room to be rebuilt
 * by hand (restore drill, 2026-12-06). The room is now photographed just
 * before it is closed, and can be put back from that photograph.
 *
 * Not restored, on purpose: time-billing sessions. Closing them refunds unused
 * time and bills played time; reopening them would move money twice. Those
 * players are back in their seats and are started again at the table.
 *
 * The photograph is one commander_system_log row (action
 * `close_day_snapshot`), so it needs no table of its own.
 */

import { ensureActivePlayerSession } from './resolveMemberUserId';
import { readAllPages, readAllOffsetPages } from './pagedRead';

export const SNAPSHOT_ACTION = 'close_day_snapshot';
export const SNAPSHOT_MAX_AGE_MS = 12 * 60 * 60 * 1000;
// 'waiting' games are open too: Close Day closes them, so the snapshot keeps them.
const LIVE_GAME = ['running', 'breaking', 'waiting'];

function fail(step, error) {
  const err = new Error(`${step}: ${error?.message || error}`);
  err.cause = error;
  return err;
}

/** Read the room as it stands. Returns null when there is nothing to save. */
export async function captureRoomSnapshot(supabase, venueId, nowIso = new Date().toISOString()) {
  const [gamesRes, tablesRes, tableSeatsRes, waitlistRes] = await Promise.all([
    supabase.from('commander_games').select('id, table_id, status').eq('venue_id', venueId).in('status', LIVE_GAME).limit(200),
    supabase.from('commander_tables')
      .select('id, table_number, status, current_game_id, mode, table_purpose, game_type, stakes')
      .eq('venue_id', venueId).in('status', ['in_use', 'reserved']).limit(200),
    readAllOffsetPages(
      () => supabase.from('commander_table_seats')
        .select('table_number, seat_number, status, player_name, member_id, seated_at')
        .eq('venue_id', venueId).neq('status', 'empty'),
      { orderColumns: [['table_number', true], ['seat_number', true]], maxRows: 50000 }
    ).then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error })),
    readAllPages(
      () => supabase.from('commander_waitlist').select('id, status').eq('venue_id', venueId).in('status', ['waiting', 'called']),
      { maxRows: 50000 }
    ).then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error })),
  ]);
  for (const [step, r] of [['games', gamesRes], ['tables', tablesRes], ['table seats', tableSeatsRes], ['waitlist', waitlistRes]]) {
    if (r.error) throw fail(`snapshot ${step}`, r.error);
  }
  const games = gamesRes.data || [];
  let seats = [];
  if (games.length > 0) {
    const gameIds = games.map((g) => g.id);
    try {
      for (let i = 0; i < gameIds.length; i += 100) {
        const chunk = gameIds.slice(i, i + 100);
        const { rows: chunkSeats } = await readAllPages(
          () => supabase.from('commander_seats')
            .select('id, game_id, seat_number, status, player_id, player_name, buyin_amount, seated_at, away_since')
            .in('game_id', chunk).neq('status', 'empty'),
          { maxRows: 50000 }
        );
        seats.push(...chunkSeats);
      }
    } catch (seatsErr) {
      throw fail('snapshot seats', seatsErr);
    }
  }
  const snapshot = {
    taken_at: nowIso,
    games,
    tables: tablesRes.data || [],
    seats,
    table_seats: tableSeatsRes.data || [],
    waitlist: waitlistRes.data || [],
    restored_at: null,
  };
  return isEmptySnapshot(snapshot) ? null : snapshot;
}

export function isEmptySnapshot(s) {
  return !s || ((s.games || []).length + (s.tables || []).length + (s.seats || []).length
    + (s.table_seats || []).length + (s.waitlist || []).length) === 0;
}

export function summarizeSnapshot(s) {
  if (isEmptySnapshot(s)) return null;
  return {
    taken_at: s.taken_at,
    games: (s.games || []).length,
    players: Math.max((s.seats || []).length, (s.table_seats || []).length),
    waitlist: (s.waitlist || []).length,
  };
}

/** The newest photograph for this venue that is recent and not yet used. */
export async function findRestorableSnapshot(supabase, venueId, nowMs = Date.now()) {
  const { data, error } = await supabase
    .from('commander_system_log')
    .select('id, created_at, details')
    .eq('venue_id', venueId)
    .eq('action', SNAPSHOT_ACTION)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw fail('find snapshot', error);
  const row = data?.[0];
  if (!row || !isRestorable(row.details, nowMs)) return null;
  return row;
}

export function isRestorable(details, nowMs = Date.now()) {
  if (isEmptySnapshot(details) || details.restored_at) return false;
  const takenMs = Date.parse(details.taken_at || '');
  return Number.isFinite(takenMs) && nowMs - takenMs <= SNAPSHOT_MAX_AGE_MS;
}

/**
 * Put the room back. A table that has been reused since the close is left
 * alone, along with its game and seats: restoring never overwrites what staff
 * have done since.
 */
export async function restoreRoomSnapshot(supabase, venueId, row, nowIso = new Date().toISOString()) {
  const s = row.details;
  const counts = { games_reopened: 0, tables_restored: 0, seats_restored: 0, waitlist_restored: 0, skipped_tables: 0 };

  const tableIds = (s.tables || []).map((t) => t.id);
  let freeNow = new Set();
  if (tableIds.length > 0) {
    const { data: current, error } = await supabase
      .from('commander_tables').select('id, status, current_game_id').eq('venue_id', venueId).in('id', tableIds).limit(200);
    if (error) throw fail('read tables', error);
    freeNow = new Set((current || []).filter((t) => t.status === 'available' && !t.current_game_id).map((t) => t.id));
  }

  const restoredGameIds = new Set();
  const restoredTableNumbers = new Set();
  for (const table of s.tables || []) {
    if (!freeNow.has(table.id)) { counts.skipped_tables++; continue; }
    const { error } = await supabase.from('commander_tables')
      .update({
        status: table.status, current_game_id: table.current_game_id, mode: table.mode,
        table_purpose: table.table_purpose, game_type: table.game_type, stakes: table.stakes,
      })
      .eq('id', table.id).eq('venue_id', venueId);
    if (error) throw fail('restore table', error);
    counts.tables_restored++;
    restoredTableNumbers.add(table.table_number);
    if (table.current_game_id) restoredGameIds.add(table.current_game_id);
  }

  for (const game of s.games || []) {
    // A game whose table was photographed must have had its table restored.
    const hadTable = (s.tables || []).some((t) => t.id === game.table_id);
    if (hadTable && !freeNow.has(game.table_id)) continue;
    const { data, error } = await supabase.from('commander_games')
      .update({ status: game.status, closed_at: null })
      .eq('id', game.id).eq('venue_id', venueId).eq('status', 'closed').select('id');
    if (error) throw fail('reopen game', error);
    if ((data || []).length > 0) { counts.games_reopened++; restoredGameIds.add(game.id); }
  }

  for (const seat of s.seats || []) {
    if (!restoredGameIds.has(seat.game_id)) continue;
    const { data, error } = await supabase.from('commander_seats')
      .update({
        status: seat.status, player_id: seat.player_id, player_name: seat.player_name,
        buyin_amount: seat.buyin_amount, seated_at: seat.seated_at, away_since: seat.away_since,
      })
      .eq('id', seat.id).eq('status', 'empty').select('id');
    if (error) throw fail('restore seat', error);
    counts.seats_restored += (data || []).length;
    // Close Day ended this visit; the player is seated again, so a new one starts.
    if ((data || []).length > 0) {
      await ensureActivePlayerSession(supabase, { venueId, playerId: seat.player_id, playerName: seat.player_name, nowIso });
    }
  }

  for (const ts of s.table_seats || []) {
    const tableWasPhotographed = (s.tables || []).some((t) => t.table_number === ts.table_number);
    if (tableWasPhotographed && !restoredTableNumbers.has(ts.table_number)) continue;
    const { error } = await supabase.from('commander_table_seats')
      .update({ status: ts.status, player_name: ts.player_name, member_id: ts.member_id, seated_at: ts.seated_at })
      .eq('venue_id', venueId).eq('table_number', ts.table_number).eq('seat_number', ts.seat_number).eq('status', 'empty');
    if (error) throw fail('restore table seat', error);
  }

  for (const game of s.games || []) {
    if (!restoredGameIds.has(game.id)) continue;
    const held = (s.seats || []).filter((x) => x.game_id === game.id).length;
    const { error } = await supabase.from('commander_games').update({ current_players: held }).eq('id', game.id);
    if (error) throw fail('recount game', error);
  }

  for (const status of ['waiting', 'called']) {
    const ids = (s.waitlist || []).filter((w) => w.status === status).map((w) => w.id);
    if (ids.length === 0) continue;
    const { data, error } = await supabase.from('commander_waitlist')
      .update({ status }).eq('venue_id', venueId).eq('status', 'removed').in('id', ids).select('id');
    if (error) throw fail('restore waitlist', error);
    counts.waitlist_restored += (data || []).length;
  }

  const { error: markErr } = await supabase.from('commander_system_log')
    .update({ details: { ...s, restored_at: nowIso, restore_counts: counts } }).eq('id', row.id);
  if (markErr) throw fail('mark snapshot used', markErr);

  return counts;
}
