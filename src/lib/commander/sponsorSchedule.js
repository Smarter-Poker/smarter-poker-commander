/**
 * Sponsor scheduling (Tournament Clock Builder, Phase 5, 2026-12-13).
 *
 * A sponsor record is one of the room's display slides
 * (commander_venue_settings.desk_customization.display_slides). Phase 5 adds
 * two optional fields to it:
 *  - weight: 1 to 10, its share of the rotation (default 1). A sponsor with
 *    weight 3 is shown three times for every one showing of a weight 1 sponsor.
 *  - time_windows: up to 4 `{ days: [0..6], start: 'HH:MM', end: 'HH:MM' }`
 *    in the room's local time (the TV's clock). A window whose end is before
 *    its start runs past midnight. No windows means all day.
 * Active dates stay the existing start_date / end_date (and starts_at / ends_at).
 *
 * Pure: no network, no storage. Shared by the slide validator, the Sponsor
 * Logos clock tile, the sponsor slides on Promotions and Combined TVs, and
 * the staff form.
 */

export const SPONSOR_WEIGHT_MIN = 1;
export const SPONSOR_WEIGHT_MAX = 10;
export const SPONSOR_WEIGHT_DEFAULT = 1;
export const SPONSOR_WINDOWS_MAX = 4;
/** A rotation never repeats more than this many turns before starting again. */
export const SPONSOR_ROTATION_MAX = 60;

export const SPONSOR_DAYS = Object.freeze([
  { value: 0, label: 'Sun' }, { value: 1, label: 'Mon' }, { value: 2, label: 'Tue' }, { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' }, { value: 5, label: 'Fri' }, { value: 6, label: 'Sat' },
]);
const ALL_DAYS = Object.freeze([0, 1, 2, 3, 4, 5, 6]);
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Weight 1 to 10; anything else is the default. */
export function cleanSponsorWeight(raw) {
  if (raw === undefined || raw === null || raw === '') return SPONSOR_WEIGHT_DEFAULT;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return SPONSOR_WEIGHT_DEFAULT;
  return Math.min(SPONSOR_WEIGHT_MAX, Math.max(SPONSOR_WEIGHT_MIN, n));
}

const minutesOf = hhmm => {
  const m = HHMM_RE.exec(String(hhmm || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * Validate time windows. Returns { ok, windows, error }. An empty list (or
 * none) is all day. A window with no days runs every day.
 */
export function cleanSponsorWindows(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, windows: [], error: '' };
  if (!Array.isArray(raw)) return { ok: false, windows: [], error: 'Time Windows Must Be A List' };
  if (raw.length > SPONSOR_WINDOWS_MAX) return { ok: false, windows: [], error: `At Most ${SPONSOR_WINDOWS_MAX} Time Windows Per Sponsor` };
  const windows = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false, windows: [], error: 'Invalid Time Window' };
    const start = String(item.start || '').trim();
    const end = String(item.end || '').trim();
    if (minutesOf(start) === null || minutesOf(end) === null) return { ok: false, windows: [], error: 'Enter Window Times As HH:MM' };
    if (start === end) return { ok: false, windows: [], error: 'A Time Window Must End After It Starts' };
    const rawDays = Array.isArray(item.days) ? item.days : [];
    const days = [...new Set(rawDays.map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
    windows.push({ days: days.length ? days : [...ALL_DAYS], start, end });
  }
  return { ok: true, windows, error: '' };
}

/** True when `now` (a Date, local time) falls in one of the sponsor's windows, or it has none. */
export function inSponsorWindows(slide, now = new Date()) {
  const windows = Array.isArray(slide?.time_windows) ? slide.time_windows : [];
  if (!windows.length) return true;
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return true;
  const day = date.getDay();
  const yesterday = (day + 6) % 7;
  const minute = date.getHours() * 60 + date.getMinutes();
  return windows.some((w) => {
    const start = minutesOf(w?.start), end = minutesOf(w?.end);
    if (start === null || end === null || start === end) return false;
    const days = Array.isArray(w.days) && w.days.length ? w.days : ALL_DAYS;
    if (start < end) return days.includes(day) && minute >= start && minute < end;
    // Past midnight: the evening part belongs to the window's day, the early part to the next day.
    return (days.includes(day) && minute >= start) || (days.includes(yesterday) && minute < end);
  });
}

/**
 * The order a rotation shows its sponsors: each appears `weight` times per
 * cycle, spread as evenly as possible (smooth weighted round robin), so a
 * heavier sponsor never runs as one long block. Returns the items themselves.
 */
export function weightedSponsorOrder(items) {
  const list = (Array.isArray(items) ? items : []).filter(Boolean);
  if (list.length < 2) return list.slice();
  let weights = list.map(item => cleanSponsorWeight(item.weight));
  let total = weights.reduce((sum, w) => sum + w, 0);
  if (total > SPONSOR_ROTATION_MAX) {
    // Keep the shares, shrink the cycle; every sponsor keeps at least one turn.
    const scale = SPONSOR_ROTATION_MAX / total;
    weights = weights.map(w => Math.max(1, Math.round(w * scale)));
    total = weights.reduce((sum, w) => sum + w, 0);
  }
  const current = weights.map(() => 0);
  const order = [];
  for (let turn = 0; turn < total; turn += 1) {
    let best = 0;
    for (let i = 0; i < list.length; i += 1) {
      current[i] += weights[i];
      if (current[i] > current[best]) best = i;
    }
    current[best] -= total;
    order.push(list[best]);
  }
  return order;
}

/** Share of the rotation each sponsor gets, as whole percents (for the staff list). */
export function sponsorShares(items) {
  const list = (Array.isArray(items) ? items : []).filter(Boolean);
  const total = list.reduce((sum, item) => sum + cleanSponsorWeight(item.weight), 0);
  return list.map(item => (total ? Math.round((cleanSponsorWeight(item.weight) / total) * 100) : 0));
}

/** A short label for a window, e.g. "Fri Sat 18:00 To 02:00". */
export function sponsorWindowLabel(window) {
  const days = Array.isArray(window?.days) && window.days.length && window.days.length < 7
    ? window.days.map(d => SPONSOR_DAYS[d]?.label).filter(Boolean).join(' ')
    : 'Every Day';
  return `${days} ${window?.start || ''} To ${window?.end || ''}`.trim();
}
