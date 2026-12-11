/**
 * High hand interval countdown (moved out of pages/commander/high-hands.js on
 * 2026-12-11 so it can be unit tested; the page file holds JSX).
 */
import { zonedParts } from './businessDate';

/**
 * Safely parse HH:MM (or HH:MM:SS) interval schedule against current wall time
 * without ever calling new Date("22:00") -> Invalid Date / NaNh NaNm.
 */
export function computeIntervalCountdown(promo, nowDate, timeZone) {
  if (!nowDate) return null;
  // A promotion's start and end times are the room's wall clock. Read "now" in
  // the room's time zone when it is known, so a manager's laptop in another
  // zone shows the same countdown as the room.
  const wall = timeZone ? zonedParts(nowDate, timeZone) : null;
  const wallOk = wall && [wall.hour, wall.minute, wall.second].every(Number.isFinite);
  const settings = promo?.settings && typeof promo.settings === 'object' ? promo.settings : {};
  const intervalMinutes = Math.max(5, Number(settings.interval_minutes || 60));

  const parseHHMM = (raw) => {
    if (!raw || typeof raw !== 'string') return null;
    const m = raw.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh > 23 || mm > 59) return null;
    return hh * 60 + mm;
  };

  const nowMinutesOfDay = wallOk ? wall.hour * 60 + wall.minute : nowDate.getHours() * 60 + nowDate.getMinutes();
  const nowSeconds = wallOk ? wall.second : nowDate.getSeconds();
  const startMin = parseHHMM(promo?.start_time);
  const endMin = parseHHMM(promo?.end_time);

  if (endMin !== null && startMin !== null) {
    const overnight = endMin <= startMin;
    const inWindow = overnight
      ? (nowMinutesOfDay >= startMin || nowMinutesOfDay < endMin)
      : (nowMinutesOfDay >= startMin && nowMinutesOfDay < endMin);
    if (!inWindow) {
      return {
        status: 'inactive_window',
        display: 'Off Schedule',
        minutesLeft: 0,
        secondsLeft: 0,
        intervalMinutes,
      };
    }
  } else if (endMin !== null && nowMinutesOfDay >= endMin) {
    return {
      status: 'ended',
      display: 'Window Ended',
      minutesLeft: 0,
      secondsLeft: 0,
      intervalMinutes,
    };
  }

  const anchorMin = startMin !== null ? startMin : 0;
  let elapsedFromAnchor = nowMinutesOfDay - anchorMin;
  if (elapsedFromAnchor < 0) elapsedFromAnchor += 24 * 60;

  const posInIntervalMin = elapsedFromAnchor % intervalMinutes;
  const totalSecondsRemaining = (intervalMinutes - posInIntervalMin) * 60 - nowSeconds;
  const clamped = Math.max(0, totalSecondsRemaining);
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;

  return {
    status: 'running',
    display: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
    minutesLeft: mins,
    secondsLeft: secs,
    urgent: clamped <= 300,
    intervalMinutes,
  };
}
