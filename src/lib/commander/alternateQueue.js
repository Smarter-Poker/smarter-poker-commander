/**
 * The alternates list (owner ruling 2026-12-23).
 *
 * The Tournament Director seats alternates: they see the list in order, click a
 * player and pick the seat. Nothing else seats one. A bust or a cancelled
 * registration only opens the chair, and a new buy-in joins the END of the list
 * while anyone is still waiting.
 */
import { LIVE_SEAT_STATUSES } from './tournamentSeating';
import { readAllPages } from './pagedRead';

const PRE_START = ['scheduled', 'registration', 'registering'];
export const isBeforeStart = (tournament) => PRE_START.includes(tournament?.status);

/** The waiting list, first in line first. Throws when it cannot be read: a failed read is not an empty list. */
export async function readAlternates(supabase, tournamentId) {
  const { data, error } = await supabase
    .from('commander_tournament_entries')
    .select('id, player_name, registered_at, created_at')
    .eq('tournament_id', tournamentId)
    .eq('status', 'alternate')
    .order('registered_at', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true })
    .limit(1000);
  if (error) throw error;
  return data || [];
}

/** What a bust or a cancellation tells the floor. Never fails the write that already happened. */
export async function alternatesWaiting(supabase, tournamentId) {
  try {
    const list = await readAlternates(supabase, tournamentId);
    return list.length ? { count: list.length, next_player_name: list[0].player_name || 'Player' } : undefined;
  } catch (err) {
    console.warn('[alternateQueue] list read failed:', err?.message || err);
    return undefined;
  }
}

/** Chairs assigned to the event, who is in them, and who still needs one. */
export async function readFloorSeats(supabase, tournament) {
  const [tablesRes, entriesRes] = await Promise.all([
    supabase.from('commander_tables').select('id, table_number, max_seats, status')
      .eq('venue_id', tournament.venue_id).eq('tournament_id', tournament.id).limit(200),
    // Every page: a field over 1,000 would otherwise be counted short.
    readAllPages(() => supabase.from('commander_tournament_entries').select('id, table_number, seat_number')
      .eq('tournament_id', tournament.id).in('status', LIVE_SEAT_STATUSES), { maxRows: 50000 }),
  ]);
  if (tablesRes.error) throw tablesRes.error;
  const tables = (tablesRes.data || []).filter((t) => t.table_number != null && t.status !== 'maintenance');
  const numbers = new Set(tables.map((t) => Number(t.table_number)));
  const live = entriesRes.rows || [];
  const seated = live.filter((e) => e.seat_number != null && numbers.has(Number(e.table_number))).length;
  const chairs = tables.reduce((sum, t) => sum + (Number(t.max_seats) || 9), 0);
  return { tables, live: live.length, unseated: live.filter((e) => e.seat_number == null).length, open: Math.max(0, chairs - seated) };
}

/**
 * A paid player the full floor has no chair for joins the alternates. They used
 * to stay 'registered' with no seat, on no list the Director could see.
 */
export async function joinAlternatesIfFloorFull(supabase, tournament, entry) {
  const floor = await readFloorSeats(supabase, tournament);
  if (!floor.tables.length || floor.open > 0) return null;
  const { data, error } = await supabase
    .from('commander_tournament_entries')
    .update({ status: 'alternate' })
    .eq('id', entry.id)
    .eq('tournament_id', tournament.id)
    .in('status', ['registered', 'active'])
    .is('seat_number', null)
    .select()
    .maybeSingle();
  if (error) throw error;
  return data || null;
}
