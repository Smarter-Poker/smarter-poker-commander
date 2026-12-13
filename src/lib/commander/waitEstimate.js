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

/** "$1/$2", "1/2" and "1 / 2" are the same game. */
export function normalizeWaitStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

/**
 * Each waiting entry's live wait (2026-12-08).
 *
 * The player's status page re-estimated from the live place in line with the
 * room's pace, but the TV waitlist board used a fixed 12 minutes a player and
 * the desk an AI figure with a 12-minute fallback, so one list read ~15, ~36
 * and ~41 minutes on three screens. Every screen now reads live_wait_minutes
 * from the list API: place in line for the same game and stakes times the
 * room's pace, the same rule as pages/api/waitlist/[id].js. Rows must arrive
 * in list order (position, then joined).
 */
export async function withLiveWaits(supabase, venueId, rows) {
  const list = Array.isArray(rows) ? rows : [];
  const paceByGame = new Map();
  const placeByGroup = new Map();
  const out = [];
  for (const r of list) {
    if (!r || r.status !== 'waiting') { out.push(r); continue; }
    const game = String(r.game_type || '').toLowerCase();
    const group = `${game}|${normalizeWaitStakes(r.stakes)}`;
    const place = (placeByGroup.get(group) || 0) + 1;
    placeByGroup.set(group, place);
    if (!paceByGame.has(game)) {
      let pace = null;
      try { pace = await venueMinutesPerPosition(supabase, venueId, { gameType: r.game_type }); } catch { pace = null; }
      paceByGame.set(game, pace);
    }
    out.push({ ...r, place_in_line: place, live_wait_minutes: estimateWaitMinutes(place, paceByGame.get(game)) });
  }
  return out;
}

/** A game's list wait on a board: the wait of its last waiting player. */
export function groupWaitMinutes(entries) {
  let max = 0;
  for (const e of entries || []) {
    const m = Number(e && e.live_wait_minutes);
    if (Number.isFinite(m) && m > max) max = m;
  }
  return max;
}

/** Rounded mean of the current waiting players' individual estimates. */
export function averageWaitMinutes(entries) {
  const estimates = entries.map(entry => entry.live_wait_minutes)
    .filter(value => typeof value === 'number' && Number.isFinite(value) && value >= 0);
  return estimates.length ? Math.round(estimates.reduce((sum, value) => sum + value, 0) / estimates.length) : null;
}
