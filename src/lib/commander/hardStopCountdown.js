/**
 * Minutes left until a charity room's Hard Stop, in the room's own time zone.
 * The dashboard loads this with its live panel, after first paint (2026-12-23):
 * the page was 0.01 kB from its first-load limit.
 */
import { browserTimeZone, zonedParts } from './businessDate';

function formatClock24To12(h, m) {
  const hour = Number(h) || 0;
  const min = Number(m) || 0;
  const ampm = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 || 12;
  return `${h12}:${String(min).padStart(2, '0')} ${ampm}`;
}

export function computeHardStopCountdown(hardStopTime, timeZone, nowDate = new Date()) {
  if (!hardStopTime || typeof hardStopTime !== 'string') return null;
  const parts = hardStopTime.split(':').map(Number);
  const h = parts[0];
  const m = parts[1];
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  const tz = timeZone || browserTimeZone();
  const zp = zonedParts(nowDate, tz);
  if (!zp) return null;
  const nowMinutes = zp.hour * 60 + zp.minute;
  const stopMinutes = h * 60 + m;
  let diff = stopMinutes - nowMinutes;
  if (diff <= 0) diff += 24 * 60;
  return {
    enabled: true,
    time: hardStopTime,
    minutesLeft: diff,
    timeFormatted: formatClock24To12(h, m),
  };
}
