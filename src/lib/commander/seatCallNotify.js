/**
 * What a seat call sends, from the room's Settings (wave-2 QA D-8): SMS on/off,
 * push on/off, the SMS cooldown and the seat-call SMS template. Pure, so the
 * decision is tested without sending anything. Before this the call routes
 * ignored all four and always used a fixed message.
 */
import { renderSmsTemplate, DEFAULT_SMS_SEAT_CALL_TEMPLATE } from './venueSettings';

/**
 * @param {object} p
 * @param {object} p.settings      effectiveVenueSettings(...)
 * @param {object} p.entry         the waitlist row BEFORE this call (last_called_at = previous call)
 * @param {string} p.venueName
 * @param {number} p.timeoutMinutes
 * @param {number} [p.nowMs]
 * @param {boolean} [p.requestSms]  the caller's own notify_sms (default true)
 * @param {boolean} [p.requestPush] the caller's own notify_push (default true)
 * @returns {{ sendSms: boolean, smsReason: string|null, smsBody: string, sendPush: boolean, pushReason: string|null }}
 */
export function planSeatCallNotifications({ settings, entry, venueName, timeoutMinutes, nowMs = Date.now(), requestSms = true, requestPush = true }) {
  const st = settings || {};
  let sendSms = Boolean(requestSms && entry?.player_phone);
  let smsReason = entry?.player_phone ? null : 'no_phone';
  if (sendSms && st.sms_notifications_enabled === false) {
    sendSms = false;
    smsReason = 'sms_disabled_in_settings';
  }
  if (sendSms && entry?.last_called_at) {
    const cooldownMs = Math.max(0, Number(st.sms_cooldown_minutes) || 0) * 60000;
    const since = nowMs - Date.parse(entry.last_called_at);
    if (Number.isFinite(since) && since >= 0 && since < cooldownMs) {
      sendSms = false;
      smsReason = 'sms_cooldown';
    }
  }
  const smsBody = renderSmsTemplate(st.sms_seat_call_template || DEFAULT_SMS_SEAT_CALL_TEMPLATE, {
    venue: venueName,
    timeout: timeoutMinutes,
  });
  let sendPush = Boolean(requestPush);
  let pushReason = null;
  if (sendPush && st.push_notifications_enabled === false) {
    sendPush = false;
    pushReason = 'push_disabled_in_settings';
  }
  return { sendSms, smsReason, smsBody, sendPush, pushReason };
}

/**
 * The "seat call timed out" SMS (Settings > SMS Timeout Template): sent once,
 * when a called player is marked no-show, if SMS is on for the room.
 */
export function planTimeoutSms({ settings, previousStatus, nextStatus, phone, venueName, timeoutMinutes }) {
  const st = settings || {};
  if (!phone) return { send: false, reason: 'no_phone', body: '' };
  if (String(previousStatus) !== 'called' || String(nextStatus) !== 'no_show') {
    return { send: false, reason: 'not_a_timeout', body: '' };
  }
  if (st.sms_notifications_enabled === false) return { send: false, reason: 'sms_disabled_in_settings', body: '' };
  const body = renderSmsTemplate(st.sms_timeout_template, { venue: venueName, timeout: timeoutMinutes ?? st.call_timeout_minutes });
  return { send: Boolean(body), reason: null, body };
}
