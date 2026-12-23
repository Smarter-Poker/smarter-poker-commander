import { readWaitlistPages } from './readWaitlistPages';

/** "$1/$3", "1 / 3" and "1/3" are one game. */
export function normalizeStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

/**
 * The place a new player takes on one game's list: one after the last player
 * waiting or called. commander_waitlist.position is NOT NULL with no default,
 * so every route that adds a player must send it. Returns { position } or { error }.
 */
export async function nextWaitlistPosition(db, { venueId, gameType, stakes }) {
  const { data, error } = await readWaitlistPages(() => db
    .from('commander_waitlist')
    .select('id, position, stakes')
    .eq('venue_id', venueId)
    .ilike('game_type', gameType)
    .in('status', ['waiting', 'called']));
  if (error) return { error };
  const wanted = normalizeStakes(stakes);
  const last = data.reduce((max, row) =>
    (normalizeStakes(row.stakes) === wanted ? Math.max(max, Number(row.position) || 0) : max), 0);
  return { position: last + 1 };
}
