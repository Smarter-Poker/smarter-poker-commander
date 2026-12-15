/**
 * Room PA Announcement Scheduler
 *
 * Sanitizes recurring time-of-day PA announcements and resolves due items
 * in the venue's local timezone with deduplication via firedKeys.
 */

export const MAX_PA_SCHEDULE_ITEMS = 25;

const HH_MM_24H_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const WEEKDAY_MAP = Object.freeze({
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
});

function cleanText(raw, maxLen) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function sanitizeDays(rawDays) {
  if (!Array.isArray(rawDays)) return [];
  const seen = new Set();
  for (const item of rawDays) {
    if (typeof item === 'boolean' || item === null || item === '') continue;
    const n = Number(item);
    if (Number.isInteger(n) && n >= 0 && n <= 6) {
      seen.add(n);
    }
  }
  return Array.from(seen).sort((a, b) => a - b);
}

export function sanitizePaSchedule(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seenIds = new Set();

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;

    const timeHhmm = cleanText(item.time_hhmm, 5);
    if (!HH_MM_24H_RE.test(timeHhmm)) continue;

    const message = cleanText(item.message, 240);
    const clipKey = cleanText(item.clip_key, 64) || null;
    if (!message && !clipKey) continue;

    const rawId = cleanText(item.id, 64);
    const id = rawId || `pa_sched_${i + 1}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const label = cleanText(item.label, 80) || 'Scheduled Announcement';
    const enabled = item.enabled !== false;
    const days = sanitizeDays(item.days);

    out.push({
      id,
      label,
      time_hhmm: timeHhmm,
      message,
      clip_key: clipKey,
      enabled,
      days,
    });

    if (out.length >= MAX_PA_SCHEDULE_ITEMS) break;
  }

  return out;
}

function resolveLocalClockParts(nowDate, timeZone) {
  const date = nowDate instanceof Date && Number.isFinite(nowDate.getTime())
    ? nowDate
    : new Date();

  if (typeof timeZone === 'string' && timeZone.trim()) {
    try {
      const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: timeZone.trim(),
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        weekday: 'short',
        hourCycle: 'h23',
      });
      const parts = formatter.formatToParts(date);
      const map = {};
      for (const p of parts) {
        map[p.type] = p.value;
      }
      const hour = map.hour === '24' ? '00' : String(map.hour || '00').padStart(2, '0');
      const minute = String(map.minute || '00').padStart(2, '0');
      const dateKey = `${map.year}-${map.month}-${map.day}`;
      const dayOfWeek = Object.prototype.hasOwnProperty.call(WEEKDAY_MAP, map.weekday)
        ? WEEKDAY_MAP[map.weekday]
        : date.getDay();
      return {
        dateKey,
        hhmm: `${hour}:${minute}`,
        dayOfWeek,
      };
    } catch {
      // Fall back to system local time if timeZone is invalid
    }
  }

  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return {
    dateKey: `${y}-${m}-${d}`,
    hhmm: `${hh}:${mm}`,
    dayOfWeek: date.getDay(),
  };
}

export function findDueScheduledAnnouncements(
  schedule,
  nowDate = new Date(),
  timeZone = null,
  firedKeys = new Set()
) {
  const cleanSchedule = sanitizePaSchedule(schedule);
  if (cleanSchedule.length === 0) return [];

  const fired = firedKeys instanceof Set ? firedKeys : new Set(Array.isArray(firedKeys) ? firedKeys : []);
  const { dateKey, hhmm, dayOfWeek } = resolveLocalClockParts(nowDate, timeZone);

  const due = [];
  for (const item of cleanSchedule) {
    if (!item.enabled) continue;
    if (item.time_hhmm !== hhmm) continue;
    if (Array.isArray(item.days) && item.days.length > 0 && !item.days.includes(dayOfWeek)) {
      continue;
    }
    const fireKey = `${dateKey}:${item.id}`;
    if (fired.has(fireKey)) continue;
    due.push({
      ...item,
      fireKey,
    });
  }

  return due;
}
