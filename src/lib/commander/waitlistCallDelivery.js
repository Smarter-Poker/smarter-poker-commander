import { randomUUID } from 'crypto';
import { isSmsNumberSuppressed, smsStatusCallbackUrl } from './smsSafety';
import { sendSMS, smsTransport, twilioSenderOptions } from './twilio';

const permanentErrors = new Set([30004, 30005, 30006, 21211, 21610, 21614]);

export function callDelivery(entry, notification, receipt) {
  const meta = notification?.metadata;
  const current = meta && String(meta.waitlist_id) === String(entry.id) &&
    Date.parse(meta.called_at) === Date.parse(entry.last_called_at) && Number(meta.call_count) === Number(entry.call_count);
  let status = entry.player_phone ? 'unknown' : 'no_phone';
  let retryable = false;
  if (current) {
    status = meta.sms_outcome || notification.status;
    if (receipt && receipt.sid === meta.message_sid) {
      if (receipt.status === 'delivered') status = 'delivered';
      if (['failed', 'undelivered'].includes(receipt.status)) {
        status = permanentErrors.has(Number(receipt.error_code)) ? 'suppressed' : 'failed';
        retryable = status === 'failed';
      }
    }
    retryable ||= status === 'failed' && meta.retryable === true;
  }
  return { sms_status: status, notification_id: current ? notification.id : null,
    retryable: Boolean(retryable && meta.attempt && entry.status === 'called' && entry.player_phone),
    retry_key: current ? meta.attempt : null };
}

export async function deliveryReceipts(db, rows) {
  const sids = rows.map(row => row.metadata?.message_sid).filter(Boolean);
  if (!sids.length) return [];
  const { data, error } = await db.from('sms_delivery_receipts').select('sid,status,error_code').in('sid', sids);
  if (error) console.warn('Waitlist carrier receipt lookup failed:', error.code);
  return data || [];
}

export async function withCallDelivery(db, venueId, rows) {
  const called = rows.filter(row => row.status === 'called');
  if (!called.length) return rows;
  const enriched = new Map();
  for (let start = 0; start < called.length; start += 60) {
    const batch = called.slice(start, start + 60);
    for (const row of await calledWithReceipts(db, venueId, batch)) enriched.set(row.id, row);
  }
  return rows.map(row => enriched.get(row.id) || row);
}

async function calledWithReceipts(db, venueId, called) {
  const { data, error } = await db.from('commander_notifications').select('id,status,metadata')
    .eq('venue_id', venueId).eq('channel', 'sms').eq('notification_type', 'called_for_seat')
    .in('metadata->>waitlist_id', called.map(row => row.id))
    .gte('created_at', new Date(Math.min(...called.map(row => Date.parse(row.last_called_at)).filter(Number.isFinite), Date.now()) - 1000).toISOString())
    .order('created_at', { ascending: false });
  if (error) console.warn('Waitlist SMS status lookup failed:', error.code);
  const receipts = await deliveryReceipts(db, data || []);
  return called.map(row => {
    const notice = data?.find(item => item.metadata?.waitlist_id === row.id &&
      Date.parse(item.metadata.called_at) === Date.parse(row.last_called_at));
    return { ...row, call_delivery: callDelivery(row, notice, receipts.find(r => r.sid === notice?.metadata?.message_sid)) };
  });
}

async function sendSeatSms(db, phone, body) {
  const transport = smsTransport();
  if (!transport) return { status: 'failed', retryable: true };
  const digits = String(phone || '').replace(/\D/g, '');
  const to = digits.length === 10 ? '+1' + digits : '+' + digits;
  if (!/^\+[1-9]\d{9,14}$/.test(to)) return { status: 'failed', retryable: false };
  if (await isSmsNumberSuppressed(db, to)) return { status: 'suppressed' };
  if (transport === 'relay') {
    const res = await sendSMS(to, body, { isSuppressed: async () => false });
    if (res?.success && res.messageId) return { status: 'sent', sid: res.messageId };
    if (res?.suppressed || res?.relayReason === 'sms_opted_out' || permanentErrors.has(Number(res?.code))) {
      return { status: 'suppressed' };
    }
    if (res?.reason === 'SMS relay unreachable') return { status: 'unknown' };
    return { status: 'failed', retryable: true };
  }
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const sender = twilioSenderOptions();
  if (!sid || !token || !sender) return { status: 'failed', retryable: true };
  try {
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        To: to, Body: body, StatusCallback: smsStatusCallbackUrl(),
        ...(sender.messagingServiceSid ? { MessagingServiceSid: sender.messagingServiceSid } : { From: sender.from }),
      }),
      signal: AbortSignal.timeout(10000),
    });
    const result = await response.json();
    if (response.ok && result.sid) return { status: 'sent', sid: result.sid };
    if (response.status >= 400 && response.status < 500) {
      return permanentErrors.has(Number(result.code)) ? { status: 'suppressed' } : { status: 'failed', retryable: true };
    }
  } catch { /* A lost acknowledgment can still mean the carrier accepted the text. */ }
  return { status: 'unknown' };
}

export async function finishSeatSms(db, notice, phone) {
  const outcome = await sendSeatSms(db, phone, notice.message);
  const { error } = await db.from('commander_notifications').update({
    status: ['suppressed','failed'].includes(outcome.status) ? 'failed' : outcome.status === 'sent' ? 'sent' : 'pending',
    metadata: { ...notice.metadata, sms_outcome: outcome.status, retryable: outcome.retryable === true,
      message_sid: outcome.sid || null },
    sent_at: outcome.sid ? new Date().toISOString() : null,
  }).eq('id', notice.id).eq('metadata->>attempt', notice.metadata.attempt);
  if (error) console.warn('Waitlist SMS result persistence failed:', error.code);
  return outcome.status;
}

export async function recordSeatSms(db, entry, { message, enabled, custom = false }) {
  if (!entry.player_phone) return 'no_phone';
  const status = enabled ? 'pending' : 'not_sent';
  const { data: notice, error } = await db.from('commander_notifications').insert({
    venue_id: entry.venue_id, player_id: entry.player_id || null, notification_type: 'called_for_seat',
    title: 'Seat Call', channel: 'sms', status: 'pending', message,
    metadata: { waitlist_id: entry.id, called_at: entry.last_called_at, call_count: entry.call_count,
      attempt: randomUUID(), sms_outcome: status, custom },
  }).select().maybeSingle();
  if (error || !notice) return 'unknown';
  return enabled ? finishSeatSms(db, notice, entry.player_phone) : status;
}
