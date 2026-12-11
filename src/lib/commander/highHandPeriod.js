/**
 * High hand period boundaries, evaluated on read (2026-12-11, lane 3).
 *
 * A High Hand promotion pays one winner per interval: `settings.interval_minutes`
 * (default 60, at least 5) counted from `start_time` (or midnight), inside the
 * `start_time`-`end_time` window when it has one; the window's end is also a
 * boundary. The same rule as the countdown on the High Hands page
 * (highHandCountdown.js), as instants in the venue's time zone.
 *
 * Decision (recorded in docs/changelog/2026-12-11-promotions-operations.md):
 * a period that has ended is NOT paid without a person. Paying a high hand
 * writes a cage payout row, which says cash left the drawer; nobody has
 * handed the player anything when a list is read. The ended period is
 * reported as "Ready To Award" with its winner (the best verified hand
 * recorded before the boundary), and one tap on Promotions Now runs the
 * existing Close Period And Award Winner path behind its confirm.
 *
 * Pure.
 */
import { zonedParts, businessDateKey, addDaysToKey, zonedTimeToDate } from './businessDate';
import { parseClock } from './promotionSchedule';
import { isPaidHighHand } from './highHandInterval';
import { comparableHandScore } from './handScore';

export function intervalMinutesOf(promo) {
  const s = promo?.settings && typeof promo.settings === 'object' ? promo.settings : {};
  return Math.max(5, Number(s.interval_minutes || 60) || 60);
}

/** Every boundary instant of the wall-clock day `key` (window opening excluded). */
export function boundariesOnDay(promo, key, timeZone) {
  const interval = intervalMinutesOf(promo);
  const startMin = parseClock(promo?.start_time);
  const endMin = parseClock(promo?.end_time);
  const anchor = startMin === null ? 0 : startMin;
  let span = 24 * 60;
  if (endMin !== null) {
    span = endMin - anchor;
    if (span <= 0) span += 24 * 60;
  }
  const out = [];
  for (let m = interval; m < span; m += interval) out.push(anchor + m);
  if (endMin !== null) out.push(anchor + span);
  return out.map((total) => {
    const dayKey = addDaysToKey(key, Math.floor(total / (24 * 60)));
    const within = total % (24 * 60);
    return zonedTimeToDate(dayKey, timeZone, Math.floor(within / 60), within % 60);
  }).filter(Boolean);
}

/** The last boundary at or before `now`, and the next one after it. */
export function periodBoundaries(promo, now = new Date(), timeZone) {
  const today = businessDateKey(now, timeZone);
  const all = [-2, -1, 0, 1]
    .flatMap((d) => boundariesOnDay(promo, addDaysToKey(today, d), timeZone))
    .sort((a, b) => a - b);
  let last = null;
  let next = null;
  for (const b of all) {
    if (b <= now) last = b;
    else if (!next) next = b;
  }
  return { last: last ? last.toISOString() : null, next: next ? next.toISOString() : null };
}

/** Best verified, unpaid, not voided hand among `hands` recorded before `beforeIso` (or all). */
export function leaderBefore(hands, beforeIso = null) {
  const cutoff = beforeIso ? new Date(beforeIso).getTime() : Infinity;
  return (Array.isArray(hands) ? hands : [])
    .filter((h) => h && h.verified_at && !isPaidHighHand(h) && String(h.status || '') !== 'rejected')
    .filter((h) => new Date(h.created_at).getTime() < cutoff)
    .reduce((best, h) => (!best || comparableHandScore(h.hand_rank) > comparableHandScore(best.hand_rank) ? h : best), null);
}

/**
 * The state of the period that started at `intervalStart`.
 *   state: 'running' | 'ready_to_award' | 'ready_to_close' | 'ended_no_hand' | 'no_promotion'
 *   ends_at: the boundary that ends the running period (null outside the window)
 *   ended_at: the boundary that ended the period, when it has ended
 *   winner: the hand to award (ready_to_award) or the paid winner (ready_to_close)
 *   minutes_left: whole minutes to ends_at
 */
export function highHandPeriodState({ promo, now = new Date(), timeZone, intervalStart, hands = [] }) {
  if (!promo) return { state: 'no_promotion', ends_at: null, ended_at: null, winner: null, minutes_left: null };
  const { last, next } = periodBoundaries(promo, now, timeZone);
  const startMs = intervalStart ? new Date(intervalStart).getTime() : -Infinity;
  const ended = Boolean(last) && new Date(last).getTime() > startMs;
  const inPeriod = (Array.isArray(hands) ? hands : []).filter((h) => h && new Date(h.created_at).getTime() >= startMs);
  const minutesLeft = next ? Math.max(0, Math.ceil((new Date(next).getTime() - now.getTime()) / 60000)) : null;
  if (!ended) {
    return { state: 'running', ends_at: next, ended_at: null, winner: leaderBefore(inPeriod), minutes_left: minutesLeft };
  }
  const paid = inPeriod.find((h) => isPaidHighHand(h) && new Date(h.created_at).getTime() < new Date(last).getTime()) || null;
  if (paid) return { state: 'ready_to_close', ends_at: next, ended_at: last, winner: paid, minutes_left: minutesLeft };
  const winner = leaderBefore(inPeriod, last);
  return {
    state: winner ? 'ready_to_award' : 'ended_no_hand',
    ends_at: next,
    ended_at: last,
    winner,
    minutes_left: minutesLeft,
  };
}

/** Exposed for the page: wall clock minutes of a promotion's start, for tests. */
export function wallMinutes(date, timeZone) {
  const p = zonedParts(date, timeZone);
  return p ? p.hour * 60 + p.minute : null;
}

const highHandPeriod = { intervalMinutesOf, boundariesOnDay, periodBoundaries, leaderBefore, highHandPeriodState };
export default highHandPeriod;
