/**
 * How long a player will wait, from this room's own history.
 *
 * The estimate was the player's position times a fixed fifteen minutes, in
 * every room, for every game. A wrong estimate is worse than none: a player
 * told "45 minutes" who is called in ten is at dinner.
 *
 * A seat opens for the list at some pace that depends on the room and the
 * game. That pace is measured directly: the gaps between consecutive seatings
 * from the list for the same game, over the last thirty days. The typical gap
 * is the minutes per position. With too little history the old fifteen stands.
 */
import { loadVenueSettings } from './venueSettings';

export const DEFAULT_MINUTES_PER_POSITION = 15;
const MIN_GAPS = 5;
const MAX_GAP_MINUTES = 180; // a longer gap is the room being closed, not a slow list
const CACHE_TTL_MS = 10 * 60 * 1000;

/** Typical minutes between seatings, or null when history is too thin. */
export function minutesPerPosition(seatedAtList) {
  const times = (Array.isArray(seatedAtList) ? seatedAtList : [])
    .map((v) => Date.parse(v || ''))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < times.length; i++) {
    const minutes = (times[i] - times[i - 1]) / 60000;
    if (minutes > 0 && minutes <= MAX_GAP_MINUTES) gaps.push(minutes);
  }
  if (gaps.length < MIN_GAPS) return null;
  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  const median = gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
  return Math.min(60, Math.max(2, median));
}

/** Position times pace, rounded to five minutes so it reads as an estimate. */
export function estimateWaitMinutes(position, pace) {
  const p = Math.max(0, Number(position) || 0);
  if (p === 0) return 0;
  const rate = Number.isFinite(pace) && pace > 0 ? pace : DEFAULT_MINUTES_PER_POSITION;
  return Math.max(5, Math.round((p * rate) / 5) * 5);
}

const _cache = new Map();

/** This room's pace for a game, falling back to the whole room, then the default. */
export async function venueMinutesPerPosition(supabase, venueId, { gameType } = {}, nowMs = Date.now()) {
  // Stakes are typed several ways ("$1/$3", "1/3"), so history is matched on
  // the game only; that is where the pace differs most anyway.
  const key = `${venueId}|${String(gameType || '').toLowerCase()}`;
  const hit = _cache.get(key);
  if (hit && nowMs - hit.at < CACHE_TTL_MS) return hit.value;

  const since = new Date(nowMs - 30 * 86400000).toISOString();
  const read = async (narrow) => {
    let q = supabase.from('commander_waitlist').select('seated_at')
      .eq('venue_id', venueId).eq('status', 'seated').gte('seated_at', since)
      .order('seated_at', { ascending: false }).limit(300);
    if (narrow && gameType) q = q.ilike('game_type', gameType);
    const { data, error } = await q;
    if (error) return null;
    return minutesPerPosition((data || []).map((r) => r.seated_at));
  };

  let value = null;
  try {
    value = gameType ? await read(true) : null;
    if (value === null) value = await read(false);
  } catch {
    value = null;
  }
  // Too little history: the room's own "Default Wait Per Player" setting, not a
  // fixed fifteen (wave-2 QA D-8).
  let fallback = DEFAULT_MINUTES_PER_POSITION;
  if (value === null) {
    try {
      const st = await loadVenueSettings(venueId, supabase);
      if (Number(st.default_wait_time_per_player) > 0) fallback = Number(st.default_wait_time_per_player);
    } catch {
      fallback = DEFAULT_MINUTES_PER_POSITION;
    }
  }
  const result = value ?? fallback;
  if (_cache.size > 500) _cache.clear();
  _cache.set(key, { at: nowMs, value: result });
  return result;
}
