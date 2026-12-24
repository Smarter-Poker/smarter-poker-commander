/**
 * Off-peak ("Happy Hour") hours of a Free Roll (2026-12-23).
 *
 * The schedule is what the room typed ("Mon-Thu 10AM-4PM"), so it means the
 * room's own clock. The sync engine and the badges each read it alone, both in
 * UTC, and the badge ignored the typed hours: a New York room paid its 10 AM
 * bonus from 5 AM. This is the one reading; every caller passes the venue's
 * time zone.
 */
import { addDaysToKey, businessDateKey, dayOfWeekOfKey, DEFAULT_TIME_ZONE, isValidTimeZone, zonedTimeToDate } from './businessDate';

const DAY_NAME_MAP = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const MAX_DAYS = 366;

function parseClockMinutes(hourStr, minStr, meridiemStr) {
  let h = parseInt(hourStr, 10);
  const m = minStr ? parseInt(minStr, 10) : 0;
  if (!Number.isFinite(h) || !Number.isFinite(m) || m < 0 || m >= 60) return null;
  const mer = String(meridiemStr || '').trim().toLowerCase();
  if (mer === 'pm' && h < 12) h += 12;
  if (mer === 'am' && h === 12) h = 0;
  if (h < 0 || h > 24 || (h === 24 && m > 0)) return null;
  return h * 60 + m;
}

function parseDays(text) {
  const range = text.match(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\s*-\s*(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/);
  if (range) {
    const days = [];
    for (let cur = DAY_NAME_MAP[range[1]]; ; cur = (cur + 1) % 7) {
      days.push(cur);
      if (cur === DAY_NAME_MAP[range[2]]) return days;
    }
  }
  if (/\b(daily|every\s*day|all\s*days|all\s*week)\b/.test(text)) return ALL_DAYS;
  const named = Object.keys(DAY_NAME_MAP).filter((d) => new RegExp(`\\b${d}[a-z]*\\b`).test(text));
  return named.length > 0 ? named.map((d) => DAY_NAME_MAP[d]) : null;
}

function parseHours(text) {
  const m = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*-\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);
  if (!m || !(m[2] || m[3] || m[5] || m[6])) return null;
  // "1-5PM" means 1 PM: a start with no AM/PM of its own takes the end's.
  const startMin = parseClockMinutes(m[1], m[2], m[3] || (m[6] && Number(m[4]) !== 12 && Number(m[1]) <= Number(m[4]) ? m[6] : ''));
  const endMin = parseClockMinutes(m[4], m[5], m[6]);
  return startMin === null || endMin === null || startMin === endMin ? null : { startMin, endMin };
}

/**
 * The windows a schedule text names, in minutes after local midnight. Several
 * windows are joined by "&", "and", "+" or ";". With no hours named it is the
 * default Mon-Thu 10:00-16:00, or 01:00-06:00 daily for "Late Night".
 */
export function parseOffPeakSchedule(scheduleText = '') {
  const text = String(scheduleText || '').replace(/[\u2010-\u2015\u2212]/g, '-').toLowerCase();
  const parts = [];
  let pending = '';
  for (const piece of text.split(/&|\+|;|\band\b|\n/)) {
    pending = pending ? `${pending} ${piece}` : piece;
    // "Mon & Wed 10AM-2PM": days with no hours yet belong to the next piece.
    if (!parseHours(pending) && !pending.includes('late')) continue;
    parts.push(pending);
    pending = '';
  }
  if (parts.length === 0) parts.push(text);
  return parts.map((part) => {
    const late = part.includes('late');
    const hours = parseHours(part) || (late ? { startMin: 60, endMin: 360 } : { startMin: 600, endMin: 960 });
    return { days: new Set(parseDays(part) || (late ? ALL_DAYS : [1, 2, 3, 4])), ...hours };
  });
}

/** Off-peak minutes between two instants, on the venue's clock. */
export function computeOffPeakOverlapMinutes(startIso, endIso, scheduleText = '', timeZone = DEFAULT_TIME_ZONE) {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE;
  const at = (key, minutes) => zonedTimeToDate(key, tz, Math.floor(minutes / 60), minutes % 60).getTime();

  const segments = [];
  const windows = parseOffPeakSchedule(scheduleText);
  const lastKey = businessDateKey(new Date(endMs), tz);
  // The night before counts too: its window may run past midnight.
  let key = addDaysToKey(businessDateKey(new Date(startMs), tz), -1);
  for (let guard = 0; key <= lastKey && guard < MAX_DAYS; guard += 1, key = addDaysToKey(key, 1)) {
    for (const { days, startMin, endMin } of windows) {
      if (!days.has(dayOfWeekOfKey(key))) continue;
      const from = Math.max(startMs, at(key, startMin));
      const wraps = endMin < startMin || endMin === 1440;
      const to = Math.min(endMs, wraps ? at(addDaysToKey(key, 1), endMin % 1440) : at(key, endMin));
      if (to > from) segments.push([from, to]);
    }
  }
  // Two windows that overlap are one stretch of time, not two.
  segments.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let reached = -Infinity;
  for (const [from, to] of segments) {
    total += Math.max(0, to - Math.max(from, reached));
    reached = Math.max(reached, to);
  }
  return Math.round(total / 600) / 100;
}

/** Is this instant inside the off-peak hours, on the venue's clock? */
export function isWithinOffPeakWindow(isoTimestamp, scheduleText = '', timeZone = DEFAULT_TIME_ZONE) {
  const ms = isoTimestamp ? Date.parse(isoTimestamp) : NaN;
  if (!Number.isFinite(ms)) return false;
  return computeOffPeakOverlapMinutes(new Date(ms).toISOString(), new Date(ms + 60000).toISOString(), scheduleText, timeZone) > 0;
}
