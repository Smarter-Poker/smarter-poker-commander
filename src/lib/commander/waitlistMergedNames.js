/**
 * A merged list keeps its history. When two desk lists become one, the rows
 * already written under the name that went away (seatings, wait history) stay
 * as they were written, so anything keyed by the game name would start the
 * merged list from nothing. The merges of the last thirty days that have not
 * been undone (commander_waitlist_merge_undo) say which names are one game.
 */
import { waitlistGameKey } from './waitlistGameChoices';

const name = part => ({ game_type: String(part?.game_type || '').trim().toLowerCase(), stakes: String(part?.stakes || '').trim() });

/** Merges still in force since `sinceIso`, oldest first: [{ keep: { game_type, stakes }, drop: { game_type, stakes } }]. */
export async function loadMergedNames(supabase, venueId, sinceIso) {
  try {
    const { data, error } = await supabase.from('commander_waitlist_merge_undo').select('created_at, snapshot')
      .eq('venue_id', venueId).is('undone_at', null).gte('created_at', sinceIso)
      .order('created_at', { ascending: true }).limit(200);
    // The table arrives with migration 20261223053130; before it, no merge is on record.
    if (error || !Array.isArray(data)) return [];
    return data.map(row => ({ keep: name(row?.snapshot?.keep), drop: name(row?.snapshot?.drop) }))
      .filter(merge => merge.keep.game_type && merge.drop.game_type);
  } catch {
    return [];
  }
}

/** (game_type, stakes) => the name that game is listed under now. Follows a name merged more than once. */
export function mergedNameResolver(merges) {
  const into = new Map();
  for (const merge of Array.isArray(merges) ? merges : []) {
    const from = waitlistGameKey(merge?.drop?.game_type, merge?.drop?.stakes);
    const to = name(merge?.keep);
    if (to.game_type && from !== waitlistGameKey(to.game_type, to.stakes)) into.set(from, to);
  }
  return (gameType, stakes) => {
    let current = { game_type: gameType, stakes };
    const seen = new Set();
    for (;;) {
      const key = waitlistGameKey(current.game_type, current.stakes);
      const next = into.get(key);
      if (!next || seen.has(key)) return current;
      seen.add(key);
      current = next;
    }
  };
}

/** The names that were merged into a game of this type and are spelled with another type. */
export function namesMergedIntoType(merges, gameType) {
  const wanted = String(gameType || '').trim().toLowerCase();
  if (!wanted) return [];
  const resolve = mergedNameResolver(merges);
  const names = new Map();
  for (const merge of Array.isArray(merges) ? merges : []) {
    const drop = name(merge?.drop);
    if (!drop.game_type || drop.game_type === wanted) continue;
    if (String(resolve(drop.game_type, drop.stakes).game_type || '').toLowerCase() !== wanted) continue;
    names.set(waitlistGameKey(drop.game_type, drop.stakes), drop);
  }
  return [...names.values()];
}
