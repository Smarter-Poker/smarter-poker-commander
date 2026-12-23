/** Checking a player out of the room (commander_player_sessions). */
export const STOP_CLOCK_FIRST = Object.freeze({
  code: 'SEAT_TIME_RUNNING',
  message: "Stop The Player's Seat Time First",
});

/** True when the visit's player still has a seat clock running in that room. */
export async function visitHasRunningClock(client, visit) {
  if (!visit?.player_id) return false;
  const { data: cards, error: cardsErr } = await client
    .from('commander_members').select('id').eq('venue_id', visit.venue_id).eq('user_id', visit.player_id);
  if (cardsErr) throw cardsErr;
  if (!cards?.length) return false;
  const { data: running, error } = await client
    .from('commander_table_sessions').select('id').eq('venue_id', visit.venue_id)
    .in('member_id', cards.map((c) => c.id)).in('status', ['active', 'paused', 'meal_break']).limit(1);
  if (error) throw error;
  return Boolean(running?.length);
}
