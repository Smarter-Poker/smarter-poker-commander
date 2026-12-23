/**
 * Write a full redraw: every seated player moves to the chair the draw gave
 * them (2026-12-23).
 *
 * Players swap chairs with each other, and uq_commander_entries_live_seat
 * refuses two players in one chair, so all the old chairs are given up in one
 * statement first. From then on the field is standing, so if any new chair
 * cannot be written, everyone goes back to the chair they had. The room keeps
 * either the old seating or the new one, never half of each.
 */
import { LIVE_SEAT_STATUSES } from './tournamentSeating';
import { runInBatches } from './batchAsync';
import { seatMovePatch } from './seatMovePatch';

const BATCH = 10;

async function release(supabase, tournamentId, ids) {
  const { error } = await supabase
    .from('commander_tournament_entries')
    .update({ table_number: null, seat_number: null })
    .eq('tournament_id', tournamentId)
    .in('id', ids)
    .in('status', LIVE_SEAT_STATUSES);
  return error || null;
}

/**
 * @param {object[]} entries rows as read: id, player_name, status, table_number, seat_number, metadata
 * @param {{ entry_id, table_number, seat_number }[]} assignments one per entry
 * @returns {Promise<{ ok: true, leftDuringDraw: string[] } | { ok: false, error, unrestored: object[] }>}
 */
export async function writeFullRedraw(supabase, { tournamentId, entries, assignments, actor = null, nowIso = new Date().toISOString() }) {
  const before = new Map(entries.map((e) => [String(e.id), e]));
  const ids = assignments.map((a) => a.entry_id);

  const releaseError = await release(supabase, tournamentId, ids);
  if (releaseError) return { ok: false, error: releaseError, unrestored: [] };

  const seat = (id, payload) => supabase
    .from('commander_tournament_entries')
    .update(payload)
    .eq('id', id)
    .eq('tournament_id', tournamentId)
    .in('status', LIVE_SEAT_STATUSES)
    .select('id')
    .maybeSingle();

  const outcomes = await runInBatches(assignments, BATCH, async (a) => {
    const prior = before.get(String(a.entry_id));
    // A new table means the dealer there has not seen them yet: seatMovePatch.
    const { data, error } = await seat(a.entry_id, seatMovePatch(prior || {}, { table: a.table_number, seat: a.seat_number }, {
      actor, at: nowIso, metadata: { move_reason: 'redraw' },
    }));
    return { id: String(a.entry_id), error: error || null, seated: Boolean(data) };
  });
  const failed = outcomes.find((o) => o.error);
  // A player busted or cancelled while the draw was being written needs no chair.
  if (!failed) return { ok: true, leftDuringDraw: outcomes.filter((o) => !o.seated).map((o) => o.id) };

  const rollbackError = await release(supabase, tournamentId, ids);
  const restored = await runInBatches(assignments, BATCH, async (a) => {
    const prior = before.get(String(a.entry_id));
    const { error } = rollbackError
      ? { error: rollbackError }
      : await seat(a.entry_id, { table_number: prior.table_number, seat_number: prior.seat_number, status: prior.status, metadata: prior.metadata || {} });
    return error ? prior : null;
  });
  return { ok: false, error: failed.error, unrestored: restored.filter(Boolean) };
}
