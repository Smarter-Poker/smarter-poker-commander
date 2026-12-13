/** Auth: PUBLIC, authenticated by Prelude's signature over the original bytes. */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { readPreludeEvent, preludeDelivery } from '../../../../src/lib/commander/preludeWebhook';
import { recordPreludeSuppression } from '../../../../src/lib/commander/preludeSuppression';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Method Not Allowed' }); }
  const event = await readPreludeEvent(req, res);
  if (!event) return;
  const payload = event.payload;
  try {
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, requireServiceRoleKey('webhooks/prelude/notify'));
    if (['marketing.subscription.stop', 'marketing.subscription.carrier_disconnect'].includes(event.type)) {
      const stopped = event.type === 'marketing.subscription.stop';
      const recorded = await recordPreludeSuppression(db, stopped ? payload.from : payload.phone_number,
        stopped ? 'opt_out' : 'carrier_disconnect', event.id);
      if (!recorded.success) throw new Error('Subscription Persistence Failed');
      return res.status(200).json({ received: true });
    }
    if (!/^transactional\.message\.(created|submitted|pending_delivery|failed|unknown|delivered)$/.test(event.type)) {
      return res.status(200).json({ received: true });
    }
    const messageId = payload.message_id || (event.type.endsWith('.created') ? payload.id : null);
    if (!messageId) return res.status(400).json({ error: 'Missing Message Identifier' });
    // Every sender uses this callback, including messages without a staff notice.
    // The transaction merges CREATED recipient data with out-of-order failures
    // and records permanent refusal before this optional UI projection advances.
    const receipt = await db.rpc('commander_record_prelude_receipt', { p_event: event });
    if (receipt.error || receipt.data?.recorded !== true) throw new Error('Carrier Receipt Persistence Failed');
    let result = await db.from('commander_notifications').select('id,status,metadata').eq('channel', 'sms')
      .contains('metadata', { message_sid: messageId }).limit(1).maybeSingle();
    if (result.error) throw result.error;
    // A signed callback may arrive before the HTTP send response is persisted.
    if (!result.data && payload.correlation_id) {
      result = await db.from('commander_notifications').select('id,status,metadata').eq('channel', 'sms')
        .contains('metadata', { attempt: payload.correlation_id }).limit(1).maybeSingle();
      if (result.error) throw result.error;
    }
    if (!result.data) return res.status(200).json({ received: true });
    const target = result.data;
    if (payload.correlation_id && target.metadata?.attempt && payload.correlation_id !== target.metadata.attempt) {
      return res.status(200).json({ received: true });
    }
    const change = preludeDelivery(event, target.metadata || {});
    if (!change) return res.status(200).json({ received: true });
    change.metadata.message_sid = messageId;
    if (change.status === 'delivered') change.delivered_at = event.created_at;
    let update = db.from('commander_notifications').update(change).eq('id', target.id).eq('status', target.status);
    update = target.metadata?.prelude_event_id
      ? update.eq('metadata->>prelude_event_id', target.metadata.prelude_event_id)
      : update.is('metadata->>prelude_event_id', null);
    update = target.metadata?.attempt
      ? update.eq('metadata->>attempt', target.metadata.attempt)
      : update.is('metadata->>attempt', null);
    const saved = await update.select('id');
    if (saved.error) throw saved.error;
    // Let the same signed provider event retry after a concurrent event wins.
    if (!saved.data?.length) return res.status(503).json({ error: 'Concurrent Delivery Update' });
    return res.status(200).json({ received: true });
  } catch (error) {
    console.warn('[prelude-notify] Delivery Persistence Failed:', error?.code || 'database_error');
    return res.status(500).json({ error: 'Delivery Persistence Failed' });
  }
}

export const config = { api: { bodyParser: false } };
