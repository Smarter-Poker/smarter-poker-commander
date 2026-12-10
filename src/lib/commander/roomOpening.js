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
