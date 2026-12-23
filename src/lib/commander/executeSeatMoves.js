/**
 * Apply a batch of seat moves without ever leaving a live player standing.
 *
 * Balance and the final table used to empty every contested chair first and
 * fill them afterwards. When a fill failed, the player had already lost their
 * chair and nothing gave it back. Here a chair is filled only once it is free:
 * a player moves straight from their old chair to the new one, in the order the
 * chairs open up. Only a true swap needs somebody to stand for a moment. That
 * player is written back to their old chair if the swap fails, or to any open
 * chair if the old one is gone, and is named in `unseated` if there is none.
 *
 * Every write matches the row as it was read, so a player who busted, was
 * verified or was moved by another device in between is left alone.
 */
import { matchEntrySnapshot } from './tournamentTicket';
import { rowConflict } from './dbErrors';
import { runInBatches } from './batchAsync';
import { seatMovePatch } from './seatMovePatch';
import { claimOpenSeat, LIVE_SEAT_STATUSES } from './tournamentSeating';

const chair = (table, seat) => `${Number(table)}:${Number(seat)}`;
const hasChair = (entry) => entry.table_number != null && entry.seat_number != null;

/**
 * @param plan [{ entry, table, seat, metadata }] entry as read, with id,
 *   player_name, status, table_number, seat_number, metadata
 * @returns {{ moved: Array, errors: Array, unseated: Array }}
 */
export async function executeSeatMoves(db, { tournamentId, plan, actor = null, at = new Date().toISOString(), action = 'Seat Move' }) {
  const moved = [];
  const errors = [];
  const unseated = [];
  // Chairs still held by a player in this batch who has not moved yet.
  const held = new Map();
  for (const step of plan) {
    if (hasChair(step.entry) && LIVE_SEAT_STATUSES.includes(step.entry.status)) {
      held.set(chair(step.entry.table_number, step.entry.seat_number), step);
    }
  }

  const write = (id, patch, snapshot) => matchEntrySnapshot(
    db.from('commander_tournament_entries').update(patch).eq('id', id).eq('tournament_id', tournamentId),
    snapshot
  ).select('id').maybeSingle();

  const fail = (step, row) => errors.push({ entry_id: step.entry.id, player_name: step.entry.player_name, ...row });

  const place = async (step) => {
    const { entry, table, seat } = step;
    const patch = seatMovePatch(entry, { table, seat }, { actor, at, metadata: step.metadata });
    const { data, error } = await write(entry.id, patch, step.standing || entry);
    if (!error && data) {
      if (hasChair(entry)) held.delete(chair(entry.table_number, entry.seat_number));
      moved.push({
        entry_id: entry.id, player_name: entry.player_name,
        from_table: entry.table_number, from_seat: entry.seat_number, to_table: table, to_seat: seat,
      });
      return true;
    }
    fail(step, error
      ? rowConflict(error, { tableNumber: table, seatNumber: seat, playerName: entry.player_name, action })
      : { code: 'ENTRY_CHANGED', error: 'This Player Changed On Another Device', collision: false });
    return false;
  };

  const sitBack = async (step) => {
    const { entry } = step;
    const { data, error: backErr } = await write(entry.id, { table_number: entry.table_number, seat_number: entry.seat_number }, step.standing);
    if (data) return;
    if (!backErr) {
      // The row changed while they stood. If somebody else dealt with them, leave it.
      const { data: now, error: nowErr } = await db.from('commander_tournament_entries')
        .select('status, table_number').eq('id', entry.id).eq('tournament_id', tournamentId).maybeSingle();
      if (!nowErr && (!now || now.table_number != null || !LIVE_SEAT_STATUSES.includes(now.status))) return;
    }
    // Their old chair is gone. Any open one, as an arrival the dealer checks.
    const seat = await claimOpenSeat(db, tournamentId, entry.id);
    if (!seat) {
      unseated.push({ entry_id: entry.id, player_name: entry.player_name });
      return;
    }
    const patch = seatMovePatch(entry, { table: seat.table_number, seat: seat.seat_number }, { actor, at, metadata: step.metadata, newChair: true });
    const { error } = await db.from('commander_tournament_entries')
      .update({ status: patch.status, metadata: patch.metadata })
      .eq('id', entry.id).eq('tournament_id', tournamentId)
      .eq('table_number', seat.table_number).eq('seat_number', seat.seat_number);
    if (error) console.error('[seat-moves] arrival flags not written', { entryId: entry.id, message: error.message });
    const row = errors.find((e) => e.entry_id === entry.id);
    if (row) row.error = `${row.error} ${entry.player_name || 'The Player'} Was Seated At Table ${seat.table_number}, Seat ${seat.seat_number} Instead.`;
    moved.push({
      entry_id: entry.id, player_name: entry.player_name,
      from_table: entry.table_number, from_seat: entry.seat_number, to_table: seat.table_number, to_seat: seat.seat_number,
    });
  };

  let waiting = [...plan];
  const standing = [];
  while (waiting.length > 0) {
    const blocked = (step) => {
      const holder = held.get(chair(step.table, step.seat));
      return Boolean(holder && holder !== step);
    };
    const ready = waiting.filter((step) => !blocked(step));
    if (ready.length > 0) {
      waiting = waiting.filter((step) => !ready.includes(step));
      await runInBatches(ready, 10, place);
      continue;
    }
    // Everybody left waits for somebody else in the list: a swap, or a chair
    // whose holder could not move. Only a swap can be opened by standing up.
    const chain = [];
    let step = waiting[0];
    while (step && !chain.includes(step)) {
      chain.push(step);
      const holder = held.get(chair(step.table, step.seat));
      step = waiting.includes(holder) ? holder : null;
    }
    if (!step) {
      const stuck = chain[chain.length - 1];
      waiting = waiting.filter((s) => s !== stuck);
      fail(stuck, { code: 'SEAT_OCCUPIED', error: `Seat ${stuck.seat} At Table ${stuck.table} Was Not Vacated`, collision: true });
      continue;
    }
    waiting = waiting.filter((s) => s !== step);
    const { data, error } = await write(step.entry.id, { table_number: null, seat_number: null }, step.entry);
    if (error || !data) {
      fail(step, error
        ? rowConflict(error, { playerName: step.entry.player_name, action })
        : { code: 'ENTRY_CHANGED', error: 'This Player Changed On Another Device', collision: false });
      continue;
    }
    held.delete(chair(step.entry.table_number, step.entry.seat_number));
    step.standing = { ...step.entry, table_number: null, seat_number: null };
    standing.push(step);
    // Walk the rest of the swap now, then seat the one who stood.
    waiting.push(step);
  }

  for (const step of standing) {
    if (!moved.some((m) => m.entry_id === step.entry.id)) await sitBack(step);
  }
  return { moved, errors, unseated };
}
