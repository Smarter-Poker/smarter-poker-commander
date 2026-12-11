/**
 * Is a promotion running right now? (2026-12-11, lane 3.)
 *
 * A promotion's dates (start_date, end_date), weekdays (days_of_week,
 * 0 = Sunday, or days_active names) and hours (start_time, end_time, an
 * end at or before the start runs past midnight) are the room's wall clock.
 * Nothing in this repository switched a Happy Hour on and off: staff had to
 * toggle it, or the TVs showed it all day. This is evaluated when the list is
 * read; it writes nothing.
 *
 * Pure. `timeZone` is the venue's IANA zone.
 */
import { zonedParts, businessDateKey, addDaysToKey, zonedTimeToDate } from './businessDate';

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export function parseClock(raw) {
  if (raw === null || raw === undefined) return null;
  const m = String(raw).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** The weekdays (0-6) a promotion runs, or null for every day. */
export function promotionWeekdays(promo) {
  const nums = Array.isArray(promo?.days_of_week)
    ? promo.days_of_week.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    : [];
  if (nums.length) return new Set(nums);
  const names = Array.isArray(promo?.days_active)
    ? promo.days_active.map((d) => DAY_NAMES.indexOf(String(d).trim().slice(0, 3).toLowerCase())).filter((d) => d >= 0)
    : [];
  return names.length ? new Set(names) : null;
}

/** True when the promotion has hours or weekdays (a time window), not only dates. */
export function hasTimeWindow(promo) {
  return parseClock(promo?.start_time) !== null || parseClock(promo?.end_time) !== null || promotionWeekdays(promo) !== null;
}

function weekdayOfKey(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * The window the promotion is in at `now`, or the next one.
 * { running, reason, startsAt, endsAt } with ISO instants where known.
 * `reason`: 'running' | 'not_started' | 'ended' | 'off_day' | 'off_hours' | 'not_active'.
 */
export function promotionWindowState(promo, now = new Date(), timeZone) {
  const status = String(promo?.status || (promo?.is_active ? 'active' : '')).toLowerCase();
  if (status !== 'active' || promo?.is_active === false) {
    return { running: false, reason: 'not_active', startsAt: null, endsAt: null };
  }
  const today = businessDateKey(now, timeZone);
  const startDate = promo?.start_date ? String(promo.start_date).slice(0, 10) : null;
  const endDate = promo?.end_date ? String(promo.end_date).slice(0, 10) : null;
  if (startDate && today < startDate) return { running: false, reason: 'not_started', startsAt: null, endsAt: null };
  if (endDate && today > endDate) return { running: false, reason: 'ended', startsAt: null, endsAt: null };

  const startMin = parseClock(promo?.start_time);
  const endMin = parseClock(promo?.end_time);
  const days = promotionWeekdays(promo);
  const wall = zonedParts(now, timeZone);
  const nowMin = wall ? wall.hour * 60 + wall.minute : now.getHours() * 60 + now.getMinutes();

  if (startMin === null && endMin === null) {
    if (days && !days.has(weekdayOfKey(today))) return { running: false, reason: 'off_day', startsAt: null, endsAt: null };
    return { running: true, reason: 'running', startsAt: null, endsAt: null };
  }

  const s = startMin === null ? 0 : startMin;
  const e = endMin === null ? 24 * 60 : endMin;
  const overnight = endMin !== null && startMin !== null && e <= s;
  // The window that matters may have opened yesterday (overnight) or today.
  const candidates = overnight ? [addDaysToKey(today, -1), today] : [today];
  for (const day of candidates) {
    if (days && !days.has(weekdayOfKey(day))) continue;
    if (startDate && day < startDate) continue;
    if (endDate && day > endDate) continue;
    const open = zonedTimeToDate(day, timeZone, Math.floor(s / 60), s % 60);
    const closeDay = overnight ? addDaysToKey(day, 1) : day;
    const close = e >= 24 * 60
      ? zonedTimeToDate(addDaysToKey(closeDay, 1), timeZone, 0, 0)
      : zonedTimeToDate(closeDay, timeZone, Math.floor(e / 60), e % 60);
    if (open && close && now >= open && now < close) {
      return { running: true, reason: 'running', startsAt: open.toISOString(), endsAt: close.toISOString() };
    }
  }

  // Not running: find the next opening within a week.
  let next = null;
  for (let i = 0; i < 8 && !next; i += 1) {
    const day = addDaysToKey(today, i);
    if (days && !days.has(weekdayOfKey(day))) continue;
    if (endDate && day > endDate) break;
    if (startDate && day < startDate) continue;
    const open = zonedTimeToDate(day, timeZone, Math.floor(s / 60), s % 60);
    if (open && open > now) next = open.toISOString();
  }
  const offDay = days && !days.has(weekdayOfKey(today));
  return { running: false, reason: offDay ? 'off_day' : 'off_hours', startsAt: next, endsAt: null };
}

/**
 * Types whose start and end times mean something else: a High Hand's times
 * are its interval schedule (the High Hands page reads them), a Bad Beat
 * Jackpot runs whenever the room is open. They are never hidden for being
 * outside their hours.
 */
export const WINDOW_EXEMPT_TYPES = Object.freeze(['high_hand', 'bad_beat']);

/** Annotates each promotion with running_now and window (no writes). */
export function annotateRunningNow(promos, now, timeZoneOf) {
  return (promos || []).map((p) => {
    const tz = typeof timeZoneOf === 'function' ? timeZoneOf(p) : timeZoneOf;
    const w = promotionWindowState(p, now, tz);
    return { ...p, running_now: w.running, window: { ...w, has_hours: hasTimeWindow(p) } };
  });
}

/**
 * For a list asked for with status=active (the TVs ask that way): a promotion
 * with hours or weekdays is listed only while its window is open, so a Happy
 * Hour shows on the TVs during the happy hour without anyone toggling it.
 */
export function onlyRunningWindowed(promos) {
  return (promos || []).filter((p) => (
    WINDOW_EXEMPT_TYPES.includes(p.promotion_type)
    || !p.window?.has_hours
    || p.running_now
  ));
}

const promotionSchedule = { parseClock, promotionWeekdays, hasTimeWindow, promotionWindowState, annotateRunningNow, onlyRunningWindowed, WINDOW_EXEMPT_TYPES };
export default promotionSchedule;
