/** The opening record is owned by Open Day, not by the room-open flag. */
export const OPEN_DAY_REQUIRED = {
  success: false,
  error: { code: 'OPEN_DAY_REQUIRED', message: 'Use Open Day To Record The Opening Bank And Open This Room' },
};

function isCalendarDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const midnight = Date.parse(`${date}T00:00:00.000Z`);
  const parsedDate = new Date(midnight);
  const [year, month, day] = date.split('-').map(Number);
  return Number.isFinite(midnight) && parsedDate.getUTCFullYear() === year
    && parsedDate.getUTCMonth() + 1 === month && parsedDate.getUTCDate() === day;
}

export function hasRecordedRoomOpening(settings, now = Date.now()) {
  const record = settings?.desk_customization?.tc_config?.last_open_day;
  if (!record || typeof record !== 'object' || Array.isArray(record)
    || !isCalendarDate(record.business_date)) return false;
  const opened = record.opened_at;
  if (typeof opened !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(opened)) return false;
  if (!isCalendarDate(opened.slice(0, 10))) return false;
  const at = Date.parse(opened);
  return Number.isFinite(at) && at <= now
    && typeof record.opening_bank === 'number' && Number.isFinite(record.opening_bank)
    && record.opening_bank >= 0;
}

/** An unchanged flag is accepted for the existing probe, but never replayed. */
export function restrictSettingsRoomOpening(filtered, existing) {
  if (filtered.room_open === undefined) return null;
  if (typeof filtered.room_open !== 'boolean') {
    return { status: 400, body: { success: false, error: 'Room Open Must Be True Or False' } };
  }
  if (filtered.room_open === true) {
    if (existing?.room_open !== true) return { status: 409, body: OPEN_DAY_REQUIRED };
    // A concurrent Close Day must not be undone by this stale settings save.
    delete filtered.room_open;
  }
  return null;
}

/** The same limit the owner's daily digest uses (World Hub loadCommanderRoomHealth). */
export const ROOM_LEFT_OPEN_HOURS = 20;
const HOUR_MS = 3600000;

/**
 * One manager alert while a room stays open past ROOM_LEFT_OPEN_HOURS without a
 * Close Day (2026-12-25). Only the owner's morning email said so before, so a
 * day could stay open for days with nobody at the room told. It never closes
 * anything: Close Day needs a real cash count. The id carries the day number,
 * so dismissing it is for today and it returns tomorrow.
 */
export function roomLeftOpenRows(settings, now = Date.now()) {
  if (settings?.room_open !== true) return [];
  const record = settings?.desk_customization?.tc_config?.last_open_day;
  const openedAt = hasRecordedRoomOpening(settings, now) ? Date.parse(record.opened_at) : NaN;
  if (!Number.isFinite(openedAt)) return [];
  const hours = Math.floor((now - openedAt) / HOUR_MS);
  if (hours < ROOM_LEFT_OPEN_HOURS) return [];
  return [{
    id: `room_left_open:${record.business_date}:${Math.floor(hours / 24)}`,
    href: '/commander/close-day',
    label: 'Close Day Was Never Run',
    detail: `Business Day ${record.business_date} Has Been Open ${hours} Hours`,
    severity: 'critical',
    category: 'room_left_open',
    rank: 0,
    since: openedAt,
  }];
}

/** A live event whose clock has not moved for this long needs a result (the digest's rule). */
export const EVENT_IDLE_HOURS = 12;

/** One manager alert per live event nobody finished. It decides no result. */
export function eventNeedsResultRows(events, now = Date.now()) {
  return (Array.isArray(events) ? events : []).flatMap((event) => {
    const clock = event?.settings?.clock_state || {};
    const stamps = [clock.levelStartedAt, clock.pausedAt, event?.actual_start, event?.scheduled_start]
      .map((value) => Date.parse(value || '')).filter(Number.isFinite);
    if (!event?.id || stamps.length === 0) return [];
    const since = Math.max(...stamps);
    const hours = Math.floor((now - since) / HOUR_MS);
    if (hours < EVENT_IDLE_HOURS) return [];
    return [{
      id: `event_needs_result:${event.id}:${Math.floor(hours / 24)}`,
      href: `/commander/tournaments/${encodeURIComponent(event.id)}`,
      label: 'Event Was Never Finished',
      detail: `${event.name || 'Tournament'} Has Been Still For ${hours} Hours`,
      severity: 'critical',
      category: 'event_needs_result',
      rank: 0,
      since,
    }];
  });
}
