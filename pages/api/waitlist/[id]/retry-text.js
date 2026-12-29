// @ts-check
import { randomUUID } from 'crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessAnyPermission, hasPermission, WAITLIST_FLOOR_KEYS } from '../../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { callDelivery, deliveryReceipts, finishSeatSms } from '../../../../src/lib/commander/waitlistCallDelivery';

// Auth: STAFF_WRITE
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const fail = (/** @type {number} */ status, /** @type {string} */ code, /** @type {string} */ message) => res.status(status).json({ success: false, error: { code, message } });
  if (req.method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  const staff = await guardWriteStaff(req, res);
  if (!staff || denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Retrying A Seat Text')) return;
  const { notification_id, retry_key } = req.body || {};
  if (!notification_id || !retry_key) return fail(400, 'VALIDATION_ERROR', 'Select A Failed Text');
  try {
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', requireServiceRoleKey('waitlist/retry-text'));
    const [player, notification, settings] = await Promise.all([
      db.from('commander_waitlist').select('*,poker_venues(auto_text_enabled)').eq('venue_id', staff.venue_id)
        .eq('id', req.query.id).eq('status', 'called').maybeSingle(),
      db.from('commander_notifications').select('*').eq('venue_id', staff.venue_id).eq('channel', 'sms')
        .eq('notification_type', 'called_for_seat').eq('metadata->>waitlist_id', req.query.id).eq('id', notification_id).maybeSingle(),
      db.from('commander_venue_settings').select('sms_notifications_enabled,call_timeout_minutes').eq('venue_id', staff.venue_id).maybeSingle(),
    ]);
    if (player.error || notification.error || settings.error) throw new Error('Receipt Read Failed');
    const entry = player.data;
    const notice = notification.data;
    if (!entry || !notice) return fail(409, 'STALE_CALL', 'Refresh The Current Call');
    if (notice.metadata?.custom && !hasPermission(staff, 'send_notifications')) return fail(403, 'FORBIDDEN', 'Custom Text Permission Required');
    const deadline = entry.call_expires_at || new Date(Date.parse(String(entry.last_called_at)) + (Number(settings.data?.call_timeout_minutes) || 5) * 60000).toISOString();
    if (!(Date.parse(String(deadline)) > Date.now()) || entry.poker_venues?.auto_text_enabled === false || settings.data?.sms_notifications_enabled === false) {
      return fail(409, 'TEXT_UNAVAILABLE', 'Texting Is Unavailable For This Call');
    }
    const [receipt] = await deliveryReceipts(db, [notice]);
    const prior = callDelivery(entry, notice, receipt);
    if (!prior.retryable || prior.retry_key !== retry_key) return fail(409, 'STALE_RECEIPT', 'Refresh The Text Status');
    const claim = await db.from('commander_notifications').update({ status: 'pending', sent_at: null,
      metadata: { ...notice.metadata, attempt: randomUUID(), message_sid: null, sms_outcome: 'pending', retryable: false } })
      .eq('venue_id', staff.venue_id).eq('id', notice.id).eq('status', notice.status)
      .eq('metadata->>attempt', retry_key).select().maybeSingle();
    if (claim.error?.message?.includes('STALE_SMS_CALL')) return fail(409, 'STALE_CALL', 'Refresh The Current Call');
    if (claim.error) throw new Error('Retry Claim Failed');
    if (!claim.data) return fail(409, 'STALE_RECEIPT', 'This Text Retry Was Already Claimed');
    const smsStatus = await finishSeatSms(db, claim.data, entry.player_phone);
    return res.status(200).json({ success: true, data: { sms_status: smsStatus } });
  } catch (/** @type {any} */ error) {
    console.warn('Seat text retry failed:', error.message);
    return fail(500, 'DATABASE_ERROR', 'Could Not Confirm The Text Status');
  }
}
