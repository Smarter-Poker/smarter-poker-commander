/** Signed Prelude SMS commands. Ownership precedes every action and reply. */
import { createClient } from '../supabaseServerClient';
import { requireServiceRoleKey } from './serviceRoleKey';
import { readPreludeEvent } from './preludeWebhook';
import { sendVenuePush } from './venuePush';
import { applyRateLimit, LIMITS } from '../apiRateLimit';
import { matchWaitlistVersion } from './waitlistDeadline';

export function normalizeSmsPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  const phone = digits.length === 10 ? '+1' + digits : '+' + digits;
  return /^\+[1-9]\d{9,14}$/.test(phone) ? phone : '';
}
export function isActiveSmsEntry(row, now = Date.now()) {
  const expiry = row.status === 'called' ? row.call_expires_at : row.hold_expires_at;
  return ['waiting', 'called'].includes(row.status) && (expiry == null || Date.parse(expiry) > now);
}
export function inboundVenue(to, env = process.env) {
  try {
    const map = JSON.parse(env.PRELUDE_INBOUND_VENUE_MAP || '{}');
    const value = Object.prototype.hasOwnProperty.call(map, to) ? Number(map[to]) : NaN;
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  } catch { return null; }
}
export function guardSnapshot(query, row) {
  for (const column of ['notes', 'pass_count', 'created_at', 'checked_in_at', 'arrival_extension_used']) {
    query = row[column] == null ? query.is(column, null) : query.eq(column, row[column]);
  }
  return matchWaitlistVersion(query, row);
}

async function persist(supabase, id, values) {
  const { data, error } = await supabase.from('commander_sms_inbound_receipts')
    .update({ ...values, updated_at: new Date().toISOString() }).eq('message_id', id).select('message_id');
  if (error || !data?.length) throw new Error('Inbound Receipt Persistence Failed');
}

export async function runPreludeInbound(req, res, processCommand) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Method Not Allowed' }); }
  const event = await readPreludeEvent(req, res);
  if (!event) return;
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  if (event.type !== 'inbound.message.received' || event.payload.channel !== 'sms') {
    return res.status(200).json({ received: true, ignored: true });
  }
  const payload = event.payload;
  const fromPhone = normalizeSmsPhone(payload.from);
  const to = String(payload.to || '').trim();
  const venueId = inboundVenue(to);
  if (!venueId) return res.status(503).json({ error: 'Inbound SMS Number Is Not Bound To A Room' });
  if (!fromPhone || !/^im_[A-Za-z0-9_-]{1,120}$/.test(payload.message_id || '') ||
      typeof payload.content?.text !== 'string' || payload.content.text.length > 4096) {
    return res.status(400).json({ error: 'Invalid Inbound SMS' });
  }
  // No action occurs unless the provider reply can be attempted through its configured owner.
  const apiKey = String(process.env.PRELUDE_API_KEY || '').trim();
  if (!apiKey) return res.status(503).json({ error: 'Prelude Notify Is Not Configured' });
  let supabase;
  const id = payload.message_id;
  let owned = false;
  try {
    supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co', requireServiceRoleKey('prelude/inbound'));
    const { error: claimError } = await supabase.from('commander_sms_inbound_receipts').insert({
      message_id: id, event_id: event.id, venue_id: venueId, state: 'processing',
    });
    if (claimError?.code === '23505') {
      const { data, error } = await supabase.from('commander_sms_inbound_receipts').select('state,venue_id')
        .eq('message_id', id).maybeSingle();
      if (error) throw new Error('Inbound Receipt Read Failed');
      if (!data) return res.status(503).json({ error: 'Another Inbound Command Is Unresolved; Review Or Retry Later' });
      // An event delivered to another callback never gains another owner. No action or reply replay.
      return res.status(200).json({ received: true, duplicate: true,
        outcome: data.venue_id === venueId ? data.state : 'message_binding_conflict' });
    }
    if (claimError) throw new Error('Inbound Receipt Claim Failed');
    owned = true;
    const result = await processCommand({ supabase, venueId, fromPhone, bodyText: payload.content.text.trim() });
    if (!result || typeof result.reply !== 'string') throw new Error('Inbound Command Returned No Result');
    await persist(supabase, id, { state: 'action_complete' });
    if (result.changed || (['checkin', 'extend', 'cancel'].includes(result.command) && !result.already_extended && result.matched !== false)) {
      await sendVenuePush(venueId, ['waitlist']);
    }
    // Persist the send boundary first. A lost acknowledgment stays unknown and is never blindly resent.
    await persist(supabase, id, { state: 'reply_started' });
    let response;
    try {
      response = await fetch('https://api.prelude.dev/v2/notify/reply', {
        method: 'POST', headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: fromPhone, text: result.reply, reply_to: id }),
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      await persist(supabase, id, { state: 'reply_unknown' });
      return res.status(200).json({ received: true, outcome: 'reply_unknown' });
    }
    const reply = await response.json().catch(() => null);
    const accepted = response.ok && typeof reply?.id === 'string';
    await persist(supabase, id, { state: accepted ? 'replied' : response.ok || response.status >= 500 ? 'reply_unknown' : 'reply_rejected',
      reply_id: accepted ? reply.id : null });
    return res.status(200).json({ received: true, outcome: accepted ? 'replied' : 'reply_not_confirmed' });
  } catch {
    // A failure after ownership may precede or follow a committed mutation. Do not manufacture retry safety.
    if (owned) {
      try { await persist(supabase, id, { state: 'action_unknown' }); } catch { /* Original processing receipt remains authoritative. */ }
    }
    return res.status(503).json({ error: owned ? 'Inbound SMS Outcome Unknown; Review Required' : 'Inbound SMS Storage Unavailable' });
  }
}
