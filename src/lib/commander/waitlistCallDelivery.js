import { randomUUID } from 'crypto';
import { sendSMS } from './sms';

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
        status = (permanentErrors.has(Number(receipt.error_code)) ||
          (receipt.provider === 'prelude' && receipt.provider_reason === 'unknown_recipient')) ? 'suppressed' : 'failed';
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
  const { data, error } = await db.from('sms_delivery_receipts').select('sid,status,error_code,provider,provider_reason').in('sid', sids);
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

async function sendSeatSms(db, phone, body, attempt, expiresAt) {
  const result = await sendSMS(phone, body, { sb: db, correlationId: attempt, expiresAt });
  return { status: result.success ? 'sent' : result.status || 'unknown',
    retryable: result.retryable === true, sid: result.messageId || null };
}

export async function finishSeatSms(db, notice, phone) {
  const outcome = await sendSeatSms(db, phone, notice.message, notice.metadata.attempt, notice.metadata.call_expires_at);
  const { error } = await db.from('commander_notifications').update({
    status: ['suppressed','failed'].includes(outcome.status) ? 'failed' : outcome.status === 'sent' ? 'sent' : 'pending',
    metadata: { ...notice.metadata, sms_outcome: outcome.status, retryable: outcome.retryable === true,
      message_sid: outcome.sid || null },
    sent_at: outcome.sid ? new Date().toISOString() : null,
  }).eq('id', notice.id).eq('metadata->>attempt', notice.metadata.attempt)
    .eq('metadata->>sms_outcome', 'pending');
  if (error) console.warn('Waitlist SMS result persistence failed:', error.code);
  return outcome.status;
}

export async function recordSeatSms(db, entry, { message, enabled, custom = false, claimNotice }) {
  if (!entry.player_phone && !claimNotice) return 'no_phone';
  const status = !entry.player_phone ? 'no_phone' : enabled ? 'pending' : 'not_sent';
  const intent = {
    venue_id: entry.venue_id, player_id: entry.player_id || null, notification_type: 'called_for_seat',
    title: 'Seat Call', channel: 'sms', status: 'pending', message,
    metadata: { waitlist_id: entry.id, called_at: entry.last_called_at, call_count: entry.call_count,
      attempt: randomUUID(), sms_outcome: status, custom, call_expires_at: entry.call_expires_at || null },
  };
  let notice;
  if (claimNotice) {
    const claim = await claimNotice(intent);
    if (!claim?.claimed) return claim?.notice?.metadata?.sms_outcome || claim?.status || 'unknown';
    notice = claim.notice;
  } else {
    const result = await db.from('commander_notifications').insert(intent).select().maybeSingle();
    if (result.error) return 'unknown';
    notice = result.data;
  }
  if (!notice) return 'unknown';
  return enabled && entry.player_phone ? finishSeatSms(db, notice, entry.player_phone) : status;
}
