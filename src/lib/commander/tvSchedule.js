/**
 * TV device control, 2026-12-11 (lane 2: TV hub device control).
 *
 * Everything a paired TV's schedule, standard screen and offline state needs,
 * stored in the device row's existing `config` JSON column
 * (commander_table_displays.config); no new columns.
 *
 *   config.tv_schedule = {
 *     enabled: true,
 *     slots: [ { label, start: 'HH:MM', end: 'HH:MM', display_mode, rotation_screens } ],  // up to 4
 *     dim_when_closed: true,
 *     closed: { start: 'HH:MM', end: 'HH:MM' } | null,
 *   }
 *   config.standard = { display_mode, rotation_screens, rotation_interval }
 *   config.schedule_hold_at = ISO time a person last sent the TV a screen by hand
 *
 * Times are venue-local wall-clock times. The schedule is evaluated when the
 * TV reads its config (lazy); nothing runs on a timer.
 *
 * Venue open hours: poker_venues stores only free text (`hours`,
 * `hours_weekday`, `hours_weekend`, e.g. "Open 24/7" or "10AM - 4AM"), which
 * cannot be read reliably, so the closed hours are marked on the schedule.
 *
 * Pure; no I/O.
 */
import { cleanDisplayMode, cleanRotationScreens } from './displayRegistration';
import { zonedParts, zonedTimeToDate, businessDateKey, addDaysToKey } from './businessDate';

export const TV_OFFLINE_AFTER_MS = 2 * 60 * 1000;
export const MAX_SCHEDULE_SLOTS = 4;
export const TV_DEVICE_TYPES = Object.freeze(['tv', 'monitor', 'projector']);

/** What a TV returns to when no standard was saved for it: the pairing default. */
export const ROOM_STANDARD = Object.freeze({
  display_mode: 'rotation',
  rotation_screens: Object.freeze(['waitlist', 'high_hand', 'promotions']),
  rotation_interval: 30,
});

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isTvDevice(dev) {
  return TV_DEVICE_TYPES.includes(String(dev?.device_type || 'tv').toLowerCase());
}

/** True when the device has not reported within two minutes (or never). */
export function isTvOffline(dev, nowMs = Date.now()) {
  if (!dev?.last_heartbeat) return true;
  const t = new Date(dev.last_heartbeat).getTime();
  if (!Number.isFinite(t)) return true;
  if (dev.is_online === false) return true;
  return nowMs - t >= TV_OFFLINE_AFTER_MS;
}

export function parseHhmm(value) {
  const m = HHMM.exec(String(value || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Half-open [start, end) in minutes of the day; end < start crosses midnight. */
export function inRange(minute, start, end) {
  if (start === end) return false;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

function cleanLabel(value, fallback) {
  const v = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  return v || fallback;
}

/**
 * The stored form of a schedule sent by the hub, or { error }.
 * `null` clears the schedule.
 */
export function cleanTvSchedule(raw) {
  if (raw === null) return { schedule: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Invalid TV Schedule' };
  const slotsIn = Array.isArray(raw.slots) ? raw.slots : [];
  if (slotsIn.length > MAX_SCHEDULE_SLOTS) return { error: `A TV Schedule Has At Most ${MAX_SCHEDULE_SLOTS} Time Ranges` };
  const slots = [];
  for (let i = 0; i < slotsIn.length; i += 1) {
    const s = slotsIn[i] || {};
    const start = parseHhmm(s.start);
    const end = parseHhmm(s.end);
    if (start === null || end === null) return { error: 'Each Time Range Needs A Start And End Time' };
    if (start === end) return { error: 'A Time Range Cannot Start And End At The Same Time' };
    const mode = cleanDisplayMode(s.display_mode);
    if (!mode) return { error: 'Unknown Screen In TV Schedule' };
    let screens = [];
    if (mode === 'rotation') {
      screens = cleanRotationScreens(s.rotation_screens);
      if (!screens) return { error: 'A Playlist Time Range Needs At Least One Screen' };
    }
    slots.push({ label: cleanLabel(s.label, `Time Range ${i + 1}`), start: String(s.start).trim(), end: String(s.end).trim(), display_mode: mode, rotation_screens: screens });
  }
  let closed = null;
  if (raw.closed && typeof raw.closed === 'object') {
    const cs = parseHhmm(raw.closed.start);
    const ce = parseHhmm(raw.closed.end);
    if (cs === null || ce === null || cs === ce) return { error: 'Closed Hours Need A Start And End Time' };
    closed = { start: String(raw.closed.start).trim(), end: String(raw.closed.end).trim() };
  }
  const dimWhenClosed = raw.dim_when_closed === true;
  if (dimWhenClosed && !closed) return { error: 'Set The Closed Hours To Dim When The Room Is Closed' };
  return { schedule: { enabled: raw.enabled !== false, slots, dim_when_closed: dimWhenClosed, closed } };
}

/** The standard screen a reset returns this TV to. */
export function standardFor(display) {
  const s = display?.config?.standard;
  const mode = cleanDisplayMode(s?.display_mode);
  if (mode) {
    const screens = cleanRotationScreens(s.rotation_screens) || [...ROOM_STANDARD.rotation_screens];
    const interval = Math.min(300, Math.max(5, Number(s.rotation_interval) || 30));
    return { display_mode: mode, rotation_screens: screens, rotation_interval: interval, saved: true };
  }
  return { ...ROOM_STANDARD, rotation_screens: [...ROOM_STANDARD.rotation_screens], saved: false };
}

/** The local start instant of the occurrence of `slot` that contains `now`. */
export function slotStartInstant(slot, now, timeZone) {
  const p = zonedParts(now, timeZone);
  const start = parseHhmm(slot.start);
  const end = parseHhmm(slot.end);
  if (!p || start === null || end === null) return null;
  const minute = p.hour * 60 + p.minute;
  let key = businessDateKey(now, timeZone, 0);
  // Crossing midnight and now in the after-midnight part: it began yesterday.
  if (start > end && minute < end) key = addDaysToKey(key, -1);
  return zonedTimeToDate(key, timeZone, Math.floor(start / 60), start % 60);
}

/**
 * What the TV should show at `now` in the venue's zone.
 * Returns { display_mode, rotation_screens, dimmed, schedule_slot, schedule_held }.
 * The first time range that contains `now` wins. A screen sent by hand during a
 * time range holds until that range ends (`config.schedule_hold_at`).
 */
export function evaluateTvSchedule(display, now = new Date(), timeZone = 'America/Chicago') {
  const base = {
    display_mode: display?.display_mode || 'rotation',
    rotation_screens: Array.isArray(display?.rotation_screens) ? display.rotation_screens : [],
    dimmed: false,
    schedule_slot: null,
    schedule_held: false,
  };
  const sched = display?.config?.tv_schedule;
  if (!sched || typeof sched !== 'object' || sched.enabled === false) return base;
  const p = zonedParts(now, timeZone);
  if (!p) return base;
  const minute = p.hour * 60 + p.minute;

  if (sched.dim_when_closed && sched.closed) {
    const cs = parseHhmm(sched.closed.start);
    const ce = parseHhmm(sched.closed.end);
    if (cs !== null && ce !== null && inRange(minute, cs, ce)) base.dimmed = true;
  }

  const slots = Array.isArray(sched.slots) ? sched.slots : [];
  const slot = slots.find((s) => {
    const a = parseHhmm(s?.start);
    const b = parseHhmm(s?.end);
    return a !== null && b !== null && inRange(minute, a, b) && cleanDisplayMode(s.display_mode);
  });
  if (!slot) return base;

  const holdAt = display?.config?.schedule_hold_at ? new Date(display.config.schedule_hold_at).getTime() : NaN;
  const began = slotStartInstant(slot, now, timeZone);
  if (Number.isFinite(holdAt) && began && holdAt >= began.getTime()) {
    return { ...base, schedule_held: true, schedule_slot: slot.label || null };
  }
  const mode = cleanDisplayMode(slot.display_mode);
  return {
    ...base,
    display_mode: mode,
    rotation_screens: mode === 'rotation' ? (cleanRotationScreens(slot.rotation_screens) || base.rotation_screens) : base.rotation_screens,
    schedule_slot: slot.label || null,
  };
}

/**
 * The device row as the TV should act on it: display_mode and
 * rotation_screens replaced by the schedule's, plus `dimmed`,
 * `schedule_slot`, `schedule_held`, and the stored values kept as
 * `stored_display_mode` / `stored_rotation_screens`.
 */
export function effectiveDisplay(display, now = new Date(), timeZone = 'America/Chicago') {
  if (!display || typeof display !== 'object') return display;
  const e = evaluateTvSchedule(display, now, timeZone);
  return {
    ...display,
    stored_display_mode: display.display_mode,
    stored_rotation_screens: display.rotation_screens,
    display_mode: e.display_mode,
    rotation_screens: e.rotation_screens,
    dimmed: e.dimmed,
    schedule_slot: e.schedule_slot,
    schedule_held: e.schedule_held,
  };
}

const tvSchedule = {
  TV_OFFLINE_AFTER_MS, MAX_SCHEDULE_SLOTS, TV_DEVICE_TYPES, ROOM_STANDARD,
  isTvDevice, isTvOffline, parseHhmm, inRange, cleanTvSchedule, standardFor,
  slotStartInstant, evaluateTvSchedule, effectiveDisplay,
};
export default tvSchedule;
