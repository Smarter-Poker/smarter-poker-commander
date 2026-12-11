/**
 * Promotion results (2026-12-11, lane 3): did a time-windowed promotion
 * (Happy Hour and the like) move play?
 *
 * For each promotion with hours, over the last `weeks` weeks:
 *  - "With" windows: the days and hours it was configured to run (its
 *    weekdays, start_time-end_time, inside start_date-end_date and not before
 *    the row was created).
 *  - "Without" windows: the same weekday and the same hours on days it did
 *    not run (before it existed, outside its dates). When there is no such
 *    day in the lookback, the same hours on the weekdays it never runs
 *    ("Same Hours, Other Days"). When neither exists the comparison is not
 *    made, and says so.
 * Per window: hours played (seat sessions overlapping the window) and the
 * average waitlist length (waiting intervals overlapping the window divided
 * by the window's length). Then the averages per window and the change.
 *
 * Caveat stated on the page: the promotion's past on/off status is not
 * recorded anywhere, so "with" assumes it ran whenever it was configured to.
 *
 * Pure.
 */
import { addDaysToKey, businessDateKey, zonedTimeToDate } from './businessDate';
import { parseClock, promotionWeekdays } from './promotionSchedule';

function weekdayOfKey(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The instants of the window that opens on `day`. */
export function windowOnDay(promo, day, timeZone) {
  const s = parseClock(promo?.start_time);
  const eRaw = parseClock(promo?.end_time);
  const start = s === null ? 0 : s;
  const end = eRaw === null ? 24 * 60 : eRaw;
  const overnight = eRaw !== null && end <= start;
  const open = zonedTimeToDate(day, timeZone, Math.floor(start / 60), start % 60);
  const closeDay = overnight ? addDaysToKey(day, 1) : day;
  const close = end >= 24 * 60
    ? zonedTimeToDate(addDaysToKey(closeDay, 1), timeZone, 0, 0)
    : zonedTimeToDate(closeDay, timeZone, Math.floor(end / 60), end % 60);
  if (!open || !close || close <= open) return null;
  return [open.getTime(), close.getTime()];
}

/** { with: [[s,e]], without: [[s,e]], baseline: 'same_weekday' | 'other_days' | null } */
export function comparisonWindows(promo, { now = new Date(), timeZone, weeks = 4 } = {}) {
  const days = promotionWeekdays(promo);
  const startDate = promo?.start_date ? String(promo.start_date).slice(0, 10) : null;
  const endDate = promo?.end_date ? String(promo.end_date).slice(0, 10) : null;
  const createdKey = promo?.created_at ? businessDateKey(new Date(promo.created_at), timeZone) : null;
  const today = businessDateKey(now, timeZone);
  const nowMs = now.getTime();
  const withW = [];
  const sameWeekday = [];
  const otherDays = [];
  for (let i = weeks * 7; i >= 0; i -= 1) {
    const day = addDaysToKey(today, -i);
    const w = windowOnDay(promo, day, timeZone);
    if (!w || w[1] > nowMs) continue; // only windows that have finished
    const wd = weekdayOfKey(day);
    const dayRuns = !days || days.has(wd);
    const datesRun = (!startDate || day >= startDate) && (!endDate || day <= endDate) && (!createdKey || day >= createdKey);
    if (dayRuns && datesRun) withW.push(w);
    else if (dayRuns) sameWeekday.push(w);
    else otherDays.push(w);
  }
  if (sameWeekday.length) return { with: withW, without: sameWeekday, baseline: 'same_weekday' };
  if (otherDays.length) return { with: withW, without: otherDays, baseline: 'other_days' };
  return { with: withW, without: [], baseline: null };
}

function overlapMs(a0, a1, b0, b1) {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

/** Total overlap of `intervals` ([s,e] ms) with one window, in ms. */
export function overlapWith(intervals, w) {
  let total = 0;
  for (const [s, e] of intervals) total += overlapMs(s, e, w[0], w[1]);
  return total;
}

/** Averages per window: hours played and the mean waitlist length. */
export function windowMetrics(windows, sessions, waits) {
  if (!windows.length) return null;
  let hours = 0;
  let waitLen = 0;
  for (const w of windows) {
    hours += overlapWith(sessions, w) / 3600000;
    waitLen += overlapWith(waits, w) / (w[1] - w[0]);
  }
  return {
    windows: windows.length,
    hours_played: Math.round((hours / windows.length) * 10) / 10,
    avg_waitlist: Math.round((waitLen / windows.length) * 10) / 10,
  };
}

export function pctChange(withV, withoutV) {
  if (!(withoutV > 0)) return null;
  return Math.round(((withV - withoutV) / withoutV) * 100);
}

/** One promotion's result. `sessions`, `waits`: arrays of [startMs, endMs]. */
export function promotionResult(promo, { sessions, waits, now, timeZone, weeks = 4 }) {
  const win = comparisonWindows(promo, { now, timeZone, weeks });
  const w = windowMetrics(win.with, sessions, waits);
  const wo = windowMetrics(win.without, sessions, waits);
  return {
    id: promo.id,
    name: promo.name,
    promotion_type: promo.promotion_type,
    baseline: win.baseline,
    with: w,
    without: wo,
    hours_change_pct: w && wo ? pctChange(w.hours_played, wo.hours_played) : null,
    waitlist_change_pct: w && wo ? pctChange(w.avg_waitlist, wo.avg_waitlist) : null,
  };
}

/** "Hours Played +12% During Happy Hour". */
export function resultSentence(label, pct, promoName) {
  if (pct === null || pct === undefined) return `${label}: No Comparison Yet For ${promoName}`;
  const sign = pct > 0 ? '+' : '';
  return `${label} ${sign}${pct}% During ${promoName}`;
}

/** Seat sessions to intervals. Paused minutes are taken off the end. */
export function sessionIntervals(rows, nowMs = Date.now()) {
  const out = [];
  for (const s of rows || []) {
    const st = new Date(s.started_at).getTime();
    let en = s.ended_at ? new Date(s.ended_at).getTime() : nowMs;
    en -= (Number(s.total_paused_minutes) || 0) * 60000;
    if (Number.isFinite(st) && Number.isFinite(en) && en > st) out.push([st, en]);
  }
  return out;
}

/** Waitlist history rows (written when a player leaves the list) and the live list to intervals. */
export function waitIntervals(historyRows, liveRows, nowMs = Date.now()) {
  const out = [];
  for (const h of historyRows || []) {
    const leftAt = new Date(h.created_at).getTime();
    const mins = Number(h.wait_time_minutes);
    if (!Number.isFinite(leftAt) || !Number.isFinite(mins) || mins <= 0) continue;
    out.push([leftAt - mins * 60000, leftAt]);
  }
  for (const w of liveRows || []) {
    const st = new Date(w.created_at).getTime();
    if (Number.isFinite(st) && st < nowMs) out.push([st, nowMs]);
  }
  return out;
}
