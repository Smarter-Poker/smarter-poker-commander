/**
 * Copying tournaments: the one place that decides what a copy carries.
 *
 * Used by POST /api/commander/tournaments/[id]/clone (one event, one or more
 * dates) and POST /api/commander/tournaments/copy-day (every event of a day,
 * Table Captain's "Copy Days"). Both used to be able to drift apart; the
 * column list below has already been wrong three times (see the dated notes).
 */
import { zonedParts, zonedTimeToDate, addDaysToKey, diffDaysKeys, isDateKey } from './businessDate';

// Configuration columns copied verbatim from the source tournament.
export const CLONE_CONFIG_COLUMNS = Object.freeze([
  'venue_id', 'description', 'tournament_type', 'variant',
  'buyin_amount', 'buyin_fee', 'starting_chips',
  'late_registration_levels', 'min_entries', 'max_entries', 'guaranteed_pool',
  'blind_structure', 'break_schedule', 'payout_structure',
  // 2026-08-20 audit fix: paying_places was omitted, so every clone silently
  // reverted to the column default of 3 paid places no matter how the source
  // event was configured. is_multi_day/total_days were lost the same way and
  // turned a Day 1/Day 2 event into a one-day freezeout.
  'paying_places', 'is_multi_day', 'total_days',
  // 2026-08-22: the same class again. is_multi_day IS copied, so a clone is a
  // Day 1/Day 2 event - but resume_time was not, and bag-and-tag prints it on
  // every bag tag (`resume_time || null`). Every clone therefore sent the field
  // home with a BLANK RETURN TIME on paper. registration_opens was lost too, so
  // the registration window never opened on schedule, and flight_label meant
  // Flight A and Flight B were indistinguishable.
  'registration_opens', 'resume_time', 'flight_label',
  'allows_rebuys', 'rebuy_amount', 'rebuy_chips', 'max_rebuys', 'rebuy_end_level',
  'allows_addon', 'addon_amount', 'addon_chips', 'addon_at_break',
  'bounty_amount', 'broadcast_to_smarter', 'series_id', 'leaderboard_id'
]);

// 2026-12-07 QA sweep: copying a Day 1A flight to make Day 1B/1C produced
// orphans - parent_tournament_id and current_day were not copied, so the new
// flights were not linked to their Day 2 and merge-flights could not see them,
// and every copy kept the label "Day 1A". A copy keeps the source's Day 2 link
// only when that Day 2 still starts after the copy (a weekly repeat of a whole
// multi-day event must not hang off last week's Day 2), and the caller may
// give the copy its own flight label.
export function flightLinkForClone(source, parent, startAt, flightLabel) {
  const out = {};
  if (source && source.is_multi_day) {
    if (source.current_day != null) out.current_day = source.current_day;
    const parentStart = parent && parent.scheduled_start ? new Date(parent.scheduled_start).getTime() : NaN;
    out.parent_tournament_id = (source.parent_tournament_id && Number.isFinite(parentStart) && parentStart > startAt.getTime())
      ? source.parent_tournament_id
      : null;
    const label = typeof flightLabel === 'string' ? flightLabel.trim() : '';
    if (label) out.flight_label = label.slice(0, 40);
  }
  return out;
}

/**
 * New 'scheduled' rows copying `source` to each start in `targetDates`.
 * registration_opens and resume_time keep their offset from the start rather
 * than stamping the source's past dates onto future copies; the clock state in
 * settings is never carried.
 */
export function buildCloneRows(source, targetDates, { name, flightLabel, parentEvent, staff, recurring = false } = {}) {
  const config = {};
  for (const col of CLONE_CONFIG_COLUMNS) {
    if (source[col] !== undefined) config[col] = source[col];
  }
  const sourceSettings = source.settings && typeof source.settings === 'object' ? source.settings : {};
  const { clock_state: _dropped, ...carriedSettings } = sourceSettings;

  const sourceStartMs = source.scheduled_start ? new Date(source.scheduled_start).getTime() : NaN;
  const shiftRelativeTimestamp = (rawTs, targetStartAt) => {
    if (!rawTs) return null;
    const origMs = new Date(rawTs).getTime();
    if (!Number.isFinite(origMs) || !Number.isFinite(sourceStartMs)) return null;
    return new Date(targetStartAt.getTime() + (origMs - sourceStartMs)).toISOString();
  };

  return targetDates.map((startAt) => ({
    ...config,
    ...(recurring ? { schedule_group_id: source.schedule_group_id || source.id } : {}),
    name: name || source.name,
    status: 'scheduled',
    scheduled_start: startAt.toISOString(),
    registration_opens: shiftRelativeTimestamp(source.registration_opens, startAt),
    resume_time: shiftRelativeTimestamp(source.resume_time, startAt),
    current_level: 0,
    ...flightLinkForClone(source, parentEvent, startAt, flightLabel),
    settings: carriedSettings,
    created_by: staff && staff.role === 'owner' ? null : (staff ? staff.id : null)
  }));
}

/**
 * Where an event of business day `sourceKey` lands when the day is copied to
 * `targetKey`: the same wall-clock time at the venue, the same number of
 * calendar days after the business day began (a 1:00 AM start on a venue with
 * a 4:00 AM rollover stays "after midnight"). DST-safe: computed in the venue
 * zone, not by adding 24-hour blocks.
 */
export function shiftStartToDay(startIso, sourceKey, targetKey, timeZone) {
  if (!isDateKey(sourceKey) || !isDateKey(targetKey)) return null;
  const p = zonedParts(startIso, timeZone);
  if (!p) return null;
  const pad = (n) => String(n).padStart(2, '0');
  const startKey = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  const dayOffset = diffDaysKeys(sourceKey, startKey);
  if (!Number.isFinite(dayOffset)) return null;
  return zonedTimeToDate(addDaysToKey(targetKey, dayOffset), timeZone, p.hour, p.minute);
}
