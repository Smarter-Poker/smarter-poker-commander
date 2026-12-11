import { apiData } from './apiShape';

export function notificationSendResult(response, tvPosted = null) {
  const payload = apiData(response);
  const sent = Number.isInteger(payload.sent_count) ? payload.sent_count : null;
  const failed = Number.isInteger(payload.failed_count) ? payload.failed_count : null;
  const text = sent === null
    ? 'Notification Request Accepted. Delivery Count Unavailable.'
    : `${sent} Sent${failed > 0 ? ` · ${failed} Failed` : ''}.`;
  return {
    type: sent === null || sent === 0 || failed > 0 || tvPosted === false ? 'error' : 'success',
    text: text + (tvPosted === true ? ' Posted To TV.' : tvPosted === false ? ' TV Post Unconfirmed. Check TV Announcements Before Retrying.' : ''),
  };
}
