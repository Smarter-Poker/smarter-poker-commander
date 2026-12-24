/**
 * Scheduled clock layouts (2026-12-13, Tournament Clock Builder).
 *
 * A room can say which saved preset its clocks use by day of week and time
 * window, for example Friday 7 PM to 2 AM uses "Friday Main". The windows are
 * stored on each preset as `display_options.schedule` (jsonb, no migration):
 *   { windows: [{ days: [5], start: '19:00', end: '02:00' }] }
 * days are 0 (Sunday) to 6 (Saturday) in the venue's own time zone; a window
 * whose end is not after its start runs past midnight into the next day, and a
 * window whose start equals its end covers the whole day.
 *
 * Which preset a clock shows: the tournament's own preset (its clock settings),
 * then the room schedule, then the preset for the tournament's type (Clock
 * Builder Phase 4, clockPresetTypes.js), then the room default, then the built-in board.
 * Pure and client-safe: the clock feeds and the editor use the same rules.
 */

import { pickClockPresetForType } from './clockPresetTypes';

export const CLOCK_SCHEDULE_DAYS = Object.freeze([
  Object.freeze({ id: 0, short: 'Sun', label: 'Sunday' }),
  Object.freeze({ id: 1, short: 'Mon', label: 'Monday' }),
  Object.freeze({ id: 2, short: 'Tue', label: 'Tuesday' }),
  Object.freeze({ id: 3, short: 'Wed', label: 'Wednesday' }),
  Object.freeze({ id: 4, short: 'Thu', label: 'Thursday' }),
  Object.freeze({ id: 5, short: 'Fri', label: 'Friday' }),
  Object.freeze({ id: 6, short: 'Sat', label: 'Saturday' }),
]);
export const CLOCK_SCHEDULE_MAX_WINDOWS = 14;
// 'type' (Clock Builder Phase 4): the preset the room chose for the tournament's type (clockPresetTypes.js).
export const CLOCK_SCHEDULE_SOURCES = Object.freeze(['tournament', 'schedule', 'type', 'default', 'none']);
const DAY_MINUTES = 1440;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const plainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
export const clockScheduleMinutes = time => {
  const m = TIME_RE.exec(String(time || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** A stored or submitted schedule, cleaned: valid windows only, at most 14. Null when there are none. */
export function normalizeClockSchedule(raw) {
  const list = Array.isArray(raw) ? raw : plainObject(raw) && Array.isArray(raw.windows) ? raw.windows : [];
  const windows = [];
  const seen = new Set();
  for (const item of list) {
    if (!plainObject(item) || windows.length >= CLOCK_SCHEDULE_MAX_WINDOWS) continue;
    const days = [...new Set((Array.isArray(item.days) ? item.days : [item.day])
      .map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
    if (!days.length || clockScheduleMinutes(item.start) === null || clockScheduleMinutes(item.end) === null) continue;
    const window = { days, start: item.start, end: item.end };
    const key = JSON.stringify(window);
    if (seen.has(key)) continue;
    seen.add(key);
    windows.push(window);
  }
  return windows.length ? { windows } : null;
}

export const clockPresetSchedule = preset => normalizeClockSchedule(preset?.display_options?.schedule);

const formatters = new Map();
function partsFormatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-US', {
      timeZone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }));
  }
  return formatters.get(timeZone);
}

/** Wall-clock parts of an instant in a time zone: weekday 0-6, minutes since local midnight, and the date. */
export function zonedClockParts(ms, timeZone) {
  let fmt;
  try { fmt = partsFormatter(timeZone || 'America/Chicago'); } catch { fmt = partsFormatter('America/Chicago'); }
  const p = {};
  for (const part of fmt.formatToParts(new Date(ms))) p[part.type] = part.value;
  const hour = Number(p.hour) % 24;
  return {
    weekday: WEEKDAYS[p.weekday], minutes: hour * 60 + Number(p.minute),
    year: Number(p.year), month: Number(p.month), day: Number(p.day), hour, minute: Number(p.minute), second: Number(p.second),
  };
}

function offsetMs(ms, timeZone) {
  const p = zonedClockParts(ms, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant a local wall time happens in a time zone. A time skipped by a
 * spring-forward change resolves to the moment the clocks jump past it; a time
 * that happens twice in the autumn resolves to its first occurrence.
 */
export function zonedTimeToUtc(year, month, day, minutes, timeZone) {
  const guess = Date.UTC(year, month - 1, day, Math.floor(minutes / 60), minutes % 60);
  const candidates = [...new Set([guess - offsetMs(guess, timeZone), guess - offsetMs(guess - offsetMs(guess, timeZone), timeZone)])].sort((a, b) => a - b);
  const matches = candidates.filter(ms => {
    const p = zonedClockParts(ms, timeZone);
    return p.year === year && p.month === month && p.day === day && p.minutes === minutes;
  });
  return matches.length ? matches[0] : candidates[candidates.length - 1];
}

/** Minutes since this window began, if it is running at these local parts; otherwise null. */
function minutesSinceStart(window, parts) {
  const start = clockScheduleMinutes(window.start), end = clockScheduleMinutes(window.end);
  const { weekday, minutes } = parts;
  for (const day of window.days) {
    if (end > start) {
      if (weekday === day && minutes >= start && minutes < end) return minutes - start;
    } else {
      // Runs past midnight (or all day when start equals end).
      if (weekday === day && minutes >= start) return minutes - start;
      if (weekday === (day + 1) % 7 && minutes < end) return DAY_MINUTES - start + minutes;
    }
  }
  return null;
}

/**
 * The schedule window running now across a room's presets. When windows
 * overlap, the one that began most recently wins, then the shorter window,
 * then the preset id, so every screen picks the same preset.
 */
export function activeClockScheduleWindow(presets, nowMs, timeZone) {
  const parts = zonedClockParts(nowMs, timeZone);
  let best = null;
  for (const preset of Array.isArray(presets) ? presets : []) {
    const schedule = clockPresetSchedule(preset);
    if (!preset?.id || !schedule) continue;
    for (const window of schedule.windows) {
      const since = minutesSinceStart(window, parts);
      if (since === null) continue;
      const span = ((clockScheduleMinutes(window.end) - clockScheduleMinutes(window.start)) + DAY_MINUTES) % DAY_MINUTES || DAY_MINUTES;
      const candidate = { preset, window, since, span };
      if (!best || since < best.since || (since === best.since && (span < best.span
        || (span === best.span && String(preset.id) < String(best.preset.id))))) best = candidate;
    }
  }
  return best ? { preset: best.preset, window: best.window } : null;
}

/** The next instant after `nowMs` at which any schedule window starts or ends. Null without windows. */
export function nextClockScheduleChange(presets, nowMs, timeZone) {
  const local = zonedClockParts(nowMs, timeZone);
  const base = Date.UTC(local.year, local.month - 1, local.day);
  let next = null;
  for (const preset of Array.isArray(presets) ? presets : []) {
    const schedule = clockPresetSchedule(preset);
    if (!schedule) continue;
    for (const window of schedule.windows) {
      const start = clockScheduleMinutes(window.start), end = clockScheduleMinutes(window.end);
      for (let offset = -1; offset <= 8; offset++) {
        const date = new Date(base + offset * 864e5);
        if (!window.days.includes(date.getUTCDay())) continue;
        const endDate = end > start ? date : new Date(date.getTime() + 864e5);
        for (const [d, m] of [[date, start], [endDate, end]]) {
          const at = zonedTimeToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), m, timeZone);
          if (at > nowMs && (next === null || at < next)) next = at;
        }
      }
    }
  }
  return next;
}

/**
 * Which preset a clock shows now and why.
 * presets: the room's saved presets. overrideId: the tournament's own preset id.
 * Returns { preset, source, window, nextChangeMs }. source is one of
 * CLOCK_SCHEDULE_SOURCES; nextChangeMs is when the schedule next starts or ends a
 * window (null for a tournament override, which no schedule can change).
 */
export function resolveClockPresetChoice({ presets = [], overrideId = null, nowMs = Date.now(), timeZone = 'America/Chicago', tournament = null } = {}) {
  const list = Array.isArray(presets) ? presets.filter(p => p && p.id) : [];
  if (overrideId) {
    const own = list.find(p => String(p.id) === String(overrideId));
    if (own) return { preset: own, source: 'tournament', window: null, nextChangeMs: null };
  }
  const nextChangeMs = nextClockScheduleChange(list, nowMs, timeZone);
  const active = activeClockScheduleWindow(list, nowMs, timeZone);
  if (active) return { preset: active.preset, source: 'schedule', window: active.window, nextChangeMs };
  // Clock Builder Phase 4: the preset the room uses for this tournament's type.
  const typed = tournament ? pickClockPresetForType(list, tournament) : null;
  if (typed) return { preset: typed.preset, source: 'type', window: null, nextChangeMs, type: typed.type };
  const fallback = list.find(p => p.is_default);
  if (fallback) return { preset: fallback, source: 'default', window: null, nextChangeMs };
  return { preset: null, source: 'none', window: null, nextChangeMs };
}

function clockTimeLabel(time) {
  const minutes = clockScheduleMinutes(time);
  if (minutes === null) return '';
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (h === 0 && m === 0) return 'Midnight';
  if (h === 12 && m === 0) return 'Noon';
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "Fri 7:00 PM To 2:00 AM", "Sat, Sun All Day", "Mon To Thu 6:00 PM To Midnight". */
export function describeClockScheduleWindow(window) {
  if (!window) return '';
  const days = [...window.days].sort((a, b) => a - b);
  const consecutive = days.length > 2 && days.every((d, i) => i === 0 || d === days[i - 1] + 1);
  const dayText = days.length === 7 ? 'Every Day'
    : consecutive ? `${CLOCK_SCHEDULE_DAYS[days[0]].short} To ${CLOCK_SCHEDULE_DAYS[days[days.length - 1]].short}`
      : days.map(d => CLOCK_SCHEDULE_DAYS[d].short).join(', ');
  if (window.start === window.end) return `${dayText} All Day`;
  return `${dayText} ${clockTimeLabel(window.start)} To ${clockTimeLabel(window.end)}`;
}

/** The editor's "Active Now" line for a resolved choice. */
export function describeClockPresetChoice(choice) {
  if (!choice || !choice.preset) return 'Original Clock';
  const name = choice.preset.name || 'Saved Preset';
  if (choice.source === 'tournament') return `${name} · Tournament Setting`;
  if (choice.source === 'schedule') return `${name} · Schedule ${describeClockScheduleWindow(choice.window)}`;
  if (choice.source === 'type') return `${name} · Tournament Type`;
  return `${name} · Room Default`;
}
