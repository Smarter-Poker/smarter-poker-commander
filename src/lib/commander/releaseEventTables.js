/**
 * Give an ended tournament's room tables back (2026-12-07, wave 2).
 *
 * A completed or cancelled event kept every table it had been assigned
 * (venue 3707: QA-B Main Event finished and still held Tables 1 and 2), so the
 * next event, and a Day 2 merge, found the room "full" and the TD screen said
 * "No Tables Assigned" while players sat at Table 1. The release shape is the
 * one tables.js (manual release) and the auto-break use.
 */
export async function releaseEventTables(db, { tournamentId, venueId }) {
  if (!tournamentId || venueId === undefined || venueId === null) return { released: 0 };
  const { data, error } = await db
    .from('commander_tables')
    .update({
      mode: 'inactive',
      table_purpose: null,
      tournament_id: null,
      game_type: null,
      stakes: null,
      status: 'available',
      assigned_at: null,
      assigned_by: null,
    })
    .eq('venue_id', venueId)
    .eq('tournament_id', tournamentId)
    .select('table_number');
  if (error) throw error;
  return { released: (data || []).length };
}

/** Statuses after which an event holds no table. */
export const ENDED_EVENT_STATUSES = ['completed', 'cancelled'];
