import { apiData } from './apiShape';

export function notificationSendResult(response, tvPosted = null) {
  const payload = apiData(response);
  const sent = Number.isInteger(payload.sent_count) ? payload.sent_count : null;
  const failed = Number.isInteger(payload.failed_count) ? payload.failed_count : null;
  const nobody = payload.recipient_count === 0 && sent === 0 && !(failed > 0);
  const text = sent === null
    ? 'Notification Request Accepted. Delivery Count Unavailable.'
    : nobody
      ? 'No Players In That Audience Right Now. Nothing Was Sent.'
      : `${sent} Sent${failed > 0 ? ` · ${failed} Failed` : ''}.`;
  return {
    type: sent === null || sent === 0 || failed > 0 || tvPosted === false ? 'error' : 'success',
    text: text + (tvPosted === true ? ' Posted To TV.' : tvPosted === false ? ' TV Post Unconfirmed. Check TV Announcements Before Retrying.' : ''),
  };
}

/**
 * The toast for a Retry. The route answers 200 with the row as it stands
 * after the attempt, so success is the row's status, not the HTTP status.
 */
export function notificationRetryResult(response) {
  const row = apiData(response).notification;
  const status = row && typeof row === 'object' ? row.status : null;
  if (status === 'sent' || status === 'delivered' || status === 'read') {
    return { type: 'success', text: 'Delivery Retried' };
  }
  const reason = typeof row?.metadata?.error === 'string' ? row.metadata.error.trim() : '';
  if (status === 'pending') {
    return { type: 'error', text: 'Still Pending. This Delivery Channel Is Not Connected Yet.' };
  }
  return { type: 'error', text: reason ? `Retry Failed. ${reason}` : 'Retry Failed. Delivery Was Not Confirmed.' };
}

/**
 * The type a row was sent as. Announcement and Alert are stored as 'custom'
 * (the table's type check has no such values) with the requested type in
 * metadata, so the stored type alone shows them as plain notifications and
 * the Announcement and Alert filters never match a row.
 */
export function notificationDisplayType(n) {
  const requested = n?.metadata?.requested_type;
  if (typeof requested === 'string' && requested) return requested;
  return n?.notification_type || n?.type || 'custom';
}

/**
 * A phone typed or picked in the composer belongs to the member it was picked
 * with. Picking another member replaces it (with nothing when that member has
 * no phone on file); it is never carried over to the next member.
 */
export function composerMemberSelection(member) {
  const m = member && typeof member === 'object' ? member : {};
  return {
    memberId: m.player_id || m.user_id || m.id || '',
    memberName: m.full_name || m.name || m.display_name
      || [m.first_name, m.last_name].filter(Boolean).join(' ') || 'Member',
    phone: typeof m.phone === 'string' ? m.phone : ''
  };
}
