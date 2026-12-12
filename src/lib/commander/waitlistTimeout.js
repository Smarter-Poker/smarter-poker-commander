import { loadVenueSettings } from './venueSettings';
import { planTimeoutSms } from './seatCallNotify';
import { sendSMS, isTwilioConfigured } from './twilio';

export async function notifyWaitlistTimeout(db, row) {
  // A late first read can reconcile a historic row, but an old or undated
  // call is no longer an actionable message for the player.
  const called = Date.parse(row.last_called_at || row.last_called);
  if (!Number.isFinite(called) || Date.now() - called >= 24 * 60 * 60 * 1000) {
    return { success: false, reason: 'historical_call' };
  }
  if (!row.player_phone) return { success: false, reason: 'no_phone' };
  try {
    const settings = await loadVenueSettings(row.venue_id, db);
    const { data: venue, error: venueErr } = await db.from('poker_venues').select('name').eq('id', row.venue_id).maybeSingle();
    if (venueErr) {
      console.warn('[waitlistTimeout] Venue name lookup failed:', venueErr.message || venueErr);
    }
    const plan = planTimeoutSms({ settings, previousStatus: 'called', nextStatus: 'no_show', phone: row.player_phone, venueName: venue?.name });
    if (!plan.send || !isTwilioConfigured()) return { success: false, reason: plan.reason || 'Twilio not configured' };
    return await sendSMS(row.player_phone, plan.body);
  } catch (error) {
    console.warn('Waitlist timeout SMS failed:', error?.message);
    return { success: false, reason: 'timeout_notification_failed' };
  }
}

// One conditional SQL UPDATE per venue: a concurrent recall, seat, extension or
// another reader cannot be overwritten. Only the transaction winner sends SMS.
export async function expireSeatCalls(db, venueId, { playerId, entryId } = {}) {
  let query = db.from('commander_waitlist')
    .update({ status: 'passed' }).eq('venue_id', venueId).eq('status', 'called')
    .lte('call_expires_at', new Date().toISOString());
  if (playerId !== undefined) query = query.eq('player_id', playerId);
  if (entryId !== undefined) query = query.eq('id', entryId);
  const { data, error } = await query.select('id,venue_id,player_phone,last_called_at,last_called');
  if (error) throw error;
  await Promise.all((data || []).map(row => notifyWaitlistTimeout(db, row)));
  return data || [];
}
