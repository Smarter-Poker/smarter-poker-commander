/**
 * Announcement manager form rules (Displays > Announcements), 2026-12-11. Pure.
 */

/**
 * Why this schedule cannot be saved, or null. An announcement whose expiry
 * had already passed was accepted and then shown nowhere, the manager list
 * included: staff saw "Announcement Published" and an empty board.
 */
export function announcementScheduleError({ starts_at, expires_at } = {}, nowMs = Date.now()) {
  const startMs = starts_at ? new Date(starts_at).getTime() : null;
  const endMs = expires_at ? new Date(expires_at).getTime() : null;
  if ((starts_at && !Number.isFinite(startMs)) || (expires_at && !Number.isFinite(endMs))) return 'Enter A Valid Date And Time';
  if (endMs !== null && endMs <= nowMs) return 'Expiration Time Has Already Passed';
  if (startMs !== null && endMs !== null && endMs <= startMs) return 'Expiration Time Must Be After Start Time';
  return null;
}

/**
 * A blank form, optionally filled from a quick template. It never carries a
 * schedule: the panel's Quick Templates merged the template into whatever the
 * form last held, so a new announcement inherited the start and expiry of the
 * announcement edited before it.
 */
export function blankAnnouncementForm(template = null) {
  return {
    title: template?.title || '',
    message: template?.message || '',
    priority: template?.priority || 'normal',
    type: template?.type || 'general',
    expires_at: '',
    starts_at: '',
  };
}

/**
 * Run an expired announcement again: a NEW form with its words, priority and
 * type, and no dates (its old expiry is in the past and would be refused).
 */
export function rerunAnnouncementForm(announcement = {}) {
  const a = announcement || {};
  return blankAnnouncementForm({
    title: a.title || '',
    message: a.message || a.content || '',
    priority: a.priority || 'normal',
    type: a.type || a.message_type || 'general',
  });
}

/** 'expired', 'scheduled' or 'live' for one stored announcement. */
export function announcementPhase(announcement, nowMs = Date.now()) {
  const a = announcement || {};
  const endMs = a.expires_at ? new Date(a.expires_at).getTime() : null;
  if (endMs !== null && Number.isFinite(endMs) && endMs <= nowMs) return 'expired';
  const startMs = a.starts_at ? new Date(a.starts_at).getTime() : null;
  if (startMs !== null && Number.isFinite(startMs) && startMs > nowMs) return 'scheduled';
  return 'live';
}

/**
 * How many are on the screens now and how many are waiting. The managers
 * load scheduled rows too, and their "Active" count included them.
 */
export function countAnnouncementPhases(list, nowMs = Date.now()) {
  const counts = { live: 0, scheduled: 0, expired: 0 };
  for (const a of Array.isArray(list) ? list : []) counts[announcementPhase(a, nowMs)] += 1;
  return counts;
}

/** "3 Live Now | 1 Scheduled" (the scheduled part only when there are any). */
export function announcementCountLabel(list, nowMs = Date.now(), liveLabel = 'Live Now') {
  const c = countAnnouncementPhases(list, nowMs);
  return c.scheduled > 0 ? `${c.live} ${liveLabel} | ${c.scheduled} Scheduled` : `${c.live} ${liveLabel}`;
}

/** How long an announcement stays on the screens: one tap instead of a date and time. */
export const ANNOUNCEMENT_DURATIONS = [
  { value: 'none', label: 'Until Removed' },
  { value: '15', label: '15 Min' },
  { value: '30', label: '30 Min' },
  { value: '60', label: '1 Hour' },
  { value: '120', label: '2 Hours' },
  { value: 'custom', label: 'Pick A Time' },
];

/** The choices a stored announcement opens the form with. Pure. */
export function scheduleChoiceFor(announcement = null) {
  const a = announcement || {};
  return { start: a.starts_at ? 'later' : 'now', show: a.expires_at ? 'custom' : 'none' };
}

/**
 * The form with its start and end resolved from the two choices:
 * start 'now' clears the start time; a timed 'show' ends that many minutes
 * after the announcement goes on the screens (its start when that is still
 * ahead, otherwise now). 'custom' keeps the typed end, 'none' clears it. Pure.
 */
export function resolveAnnouncementSchedule(form = {}, { start = 'now', show = 'none' } = {}, nowMs = Date.now()) {
  const starts_at = start === 'later' ? (form.starts_at || '') : '';
  let expires_at = '';
  if (show === 'custom') {
    expires_at = form.expires_at || '';
  } else if (show !== 'none') {
    const minutes = Number(show);
    const startMs = starts_at ? new Date(starts_at).getTime() : NaN;
    const base = Number.isFinite(startMs) && startMs > nowMs ? startMs : nowMs;
    if (Number.isFinite(minutes) && minutes > 0) expires_at = new Date(base + minutes * 60000).toISOString();
  }
  return { ...form, starts_at, expires_at };
}

const announcementForm = {
  announcementScheduleError,
  blankAnnouncementForm,
  rerunAnnouncementForm,
  announcementPhase,
  countAnnouncementPhases,
  announcementCountLabel,
  ANNOUNCEMENT_DURATIONS,
  scheduleChoiceFor,
  resolveAnnouncementSchedule,
};
export default announcementForm;
