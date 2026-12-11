import { deadlineElapsed } from './waitlistDeadline';
import { normalizeWaitStakes } from './waitEstimate';
import { readWaitlistPages } from './readWaitlistPages';

async function readActiveWaitlist(db, venueId, gameType) {
  const forPosition = gameType !== undefined;
  const { data, error } = await readWaitlistPages(() => {
    const page = db.from('commander_waitlist')
      .select(forPosition ? 'id, stakes, position, created_at, status, hold_expires_at' : '*')
      .eq('venue_id', venueId);
    return forPosition ? page.ilike('game_type', gameType).eq('status', 'waiting')
      : page.in('status', ['waiting', 'called']);
  });
  if (error) return { data: null, error };
  data.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity)
    || Date.parse(a.created_at) - Date.parse(b.created_at));
  return { data, error: null };
}

export async function activeDeskWaitlist(db, venueId) {
  return readActiveWaitlist(db, venueId);
}

export async function liveWaitlistPosition(db, entry) {
  const { data, error } = await readActiveWaitlist(db, entry.venue_id, entry.game_type || '');
  if (error) throw error;
  const now = Date.now();
  const targetStakes = normalizeWaitStakes(entry.stakes);
  const index = data.filter(row => !deadlineElapsed(row, now) && normalizeWaitStakes(row.stakes) === targetStakes)
    .findIndex(row => String(row.id) === String(entry.id));
  return index < 0 ? null : index + 1;
}
