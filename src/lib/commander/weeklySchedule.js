/**
 * Weekly recurring schedule dates in the venue's own time zone (2026-12-13).
 *
 * One rule for the Season Console schedule generator and for
 * POST /api/commander/tournaments repeat_weeks, so the two never disagree:
 *
 *  - Week N is the SAME LOCAL WALL TIME seven calendar days later in the
 *    venue zone. A fixed 7 x 86,400,000 ms step drifts an hour across a DST
 *    change (a 7:00 PM league became 6:00 PM or 8:00 PM after the clocks moved).
 *  - A skip date (YYYY-MM-DD) is compared with the event's LOCAL date. The UTC
 *    date of a 7:00 PM Central event is already the next day, so a holiday
 *    typed as 2026-12-24 never matched and the event was created anyway.
 *
 * Pure: no I/O, safe on the server and in the browser.
 */
import { zonedParts, zonedTimeToDate, addDaysToKey, isDateKey } from './businessDate';

function pad(n) {
  return String(n).padStart(2, '0');
}

/** Normalise free-form skip dates to a Set of valid YYYY-MM-DD keys. */
export function skipDateSet(skipDates) {
  const list = Array.isArray(skipDates)
    ? skipDates
    : String(skipDates || '').split(/[\s,]+/);
  return new Set(
    list.map((d) => String(d || '').trim().slice(0, 10)).filter((d) => isDateKey(d))
  );
}

/** The local calendar date (YYYY-MM-DD) of an instant in `timeZone`. */
export function localDateKey(instant, timeZone) {
  const p = zonedParts(instant, timeZone);
  if (!p) return null;
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/**
 * Every weekly occurrence of `start` for `weeks` weeks.
 * Returns [{ week, dateKey, start: Date, shiftMs, skipped }], one per week
 * (skipped ones included and flagged, so callers can keep week numbering).
 * `shiftMs` is the instant offset from the first event, for moving
 * registration_opens / resume_time with the event.
 */
export function weeklyOccurrences({ start, timeZone, weeks, skipDates } = {}) {
  const first = start instanceof Date ? start : new Date(start);
  if (Number.isNaN(first.getTime())) return [];
  const p = zonedParts(first, timeZone);
  if (!p) return [];
  const total = Math.max(0, Math.floor(Number(weeks) || 0));
  const skip = skipDates instanceof Set ? skipDates : skipDateSet(skipDates);
  const firstKey = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  const out = [];
  for (let week = 0; week < total; week += 1) {
    const dateKey = addDaysToKey(firstKey, week * 7);
    const at = week === 0 ? first : zonedTimeToDate(dateKey, timeZone, p.hour, p.minute);
    if (!at) continue;
    out.push({ week, dateKey, start: at, shiftMs: at.getTime() - first.getTime(), skipped: skip.has(dateKey) });
  }
  return out;
}
