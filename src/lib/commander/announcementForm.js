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

const announcementForm = { announcementScheduleError, blankAnnouncementForm };
export default announcementForm;
