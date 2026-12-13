/**
 * Pure client-safe waitlist wait-time estimation helpers.
 *
 * Split from waitEstimate.js so browser pages (such as /commander/waitlist/desk)
 * can compute wait estimates without pulling server-only venueSettings /
 * supabaseServerClient / serviceRoleKey modules into client First-Load JS.
 */

export const DEFAULT_MINUTES_PER_POSITION = 15;
const MIN_GAPS = 5;
const MAX_GAP_MINUTES = 180; // a longer gap is the room being closed, not a slow list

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

/** "$1/$2", "1/2" and "1 / 2" are the same game. */
export function normalizeWaitStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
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
