/**
 * Exports page date presets (r3 sweep 2026-12-11).
 *
 * The presets are counted from the venue's business today, which the exports
 * list route returns (`business_today`, venue zone and rollover hour). The
 * page used to count from `businessDateKey(new Date())`, the Chicago calendar
 * date with a midnight rollover, so "Today" in another zone, or after
 * midnight before a 4 AM rollover, exported the wrong day.
 */
import { addDaysToKey, isDateKey } from './businessDate';

/** `{ from, to }` for a preset key counted from `today`; empty for 'all' or no today. */
export function exportPresetRange(key, today) {
  if (key === 'all' || !isDateKey(String(today || ''))) return { from: '', to: '' };
  if (key === 'today') return { from: today, to: today };
  if (key === '7d') return { from: addDaysToKey(today, -6), to: today };
  if (key === '30d') return { from: addDaysToKey(today, -29), to: today };
  if (key === 'ytd') return { from: `${today.slice(0, 4)}-01-01`, to: today };
  return { from: '', to: '' };
}
