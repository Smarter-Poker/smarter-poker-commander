import { randomUUID, createHash } from 'crypto';
import { deliverClaimedSeatCall } from '../../../pages/api/waitlist/[id]/call';
import { sendVenuePush } from './venuePush';
import { isSmsConfigured } from './sms';

// Persisted only by the winning occupied-to-empty transaction. Even legacy
// null timestamps get a fresh generation when the same player returns.
export function seatVacancyKey() {
  return randomUUID();
}

// A retry of one timestamped occupant keeps its original vacancy authority.
// This server-only hash exposes no name or member identifier in the key.
export function seatRemovalKey(venueId, tableNumber, seatNumber, expected) {
  return 'unseat:' + createHash('sha256').update(JSON.stringify([
    String(venueId),Number(tableNumber),Number(seatNumber),expected.member_id ?? null,
    expected.player_name ?? null,expected.seated_at,
  ])).digest('hex');
}

/** Called in the request that actually released the seat, before its response.
 * No worker, retry loop or client timer can initiate player notifications.
 */
export async function notifySeatOpened(db, { venueId, tableNumber, seatNumber, vacancyKey, staff, req, committedClaim = null }) {
  const smsReady = isSmsConfigured();
  if (!committedClaim && !smsReady) return { reason: 'sms_provider_unconfigured', sms_status: 'not_called' };
  let claim;
  let delivery = null;
  let outcomeChanged = false;
  try {
    const result = committedClaim ? {data:committedClaim,error:null} : await db.rpc('commander_claim_seat_open_call', {
      p_venue: venueId, p_table: tableNumber, p_seat: seatNumber, p_vacancy: vacancyKey,
    });
    claim = result.data;
    if (result.error) throw result.error;
    if (claim?.claimed && !smsReady) return { reason: 'sms_provider_unconfigured', sms_status: 'unknown' };
    if (claim?.claimed) {
      const { data: row, error: readError } = await db.from('commander_waitlist')
        .select('*,poker_venues(id,name,auto_text_enabled)').eq('venue_id',venueId).eq('id',claim.updated_entry.id)
        .eq('status','called').eq('last_called_at',claim.updated_entry.last_called_at).maybeSingle();
      if (readError) throw readError;
      if (row) {
        const seatOpenDispatch = { claimed:true, claimNotice:async intent => {
          const {data,error}=await db.rpc('commander_claim_seat_open_sms',{
            p_venue:venueId,p_vacancy:vacancyKey,p_entry:row.id,p_called_at:row.last_called_at,p_call_count:row.call_count,p_notice:intent,
          });
          if(error) throw error;
          seatOpenDispatch.claimed=data?.claimed === true;
          return data;
        }};
        delivery = await deliverClaimedSeatCall({
          entry: { ...claim.entry, poker_venues: row.poker_venues }, updatedEntry: row,
          staff: { ...staff, venue_id: venueId }, req, resolvedTableNumber: tableNumber, now: row.last_called_at,
          nextCallCount: row.call_count, id: row.id, seatOpenDispatch,
        });
        outcomeChanged = seatOpenDispatch.claimed;
        const saved = await db.from('commander_seat_open_calls')
          .update({sms_status:delivery?.call_delivery?.sms_status || 'unknown'}).eq('venue_id',venueId).eq('vacancy_key',vacancyKey);
        if(saved?.error) console.error('[seat-open-call] delivery summary persistence failed:',saved.error.message);
      }
    }
  } catch (error) {
    // The seat and its billing transition have already committed. Preserve that
    // result and report the notification failure without replaying the removal.
    console.error('[seat-open-call] notification not confirmed:', error?.message || error);
    return { reason: 'notification_unconfirmed', sms_status: 'unknown' };
  } finally {
    // The committed chair/queue was already published before billing/SMS.
    // Only delivery history changed here, so do not delay or repeat floor state.
    if (outcomeChanged) await sendVenuePush(venueId, ['waitlist']);
  }
  return { reason: claim?.reason || 'unconfirmed', sms_status: delivery?.call_delivery?.sms_status || (claim?.claimed ? 'unknown' : 'not_called') };
}

/** Snapshot must precede billing/session completion, so a late request cannot
 * use a newly seated player's identity as authority to clear their chair. */
export async function readSeatOccupancy(db, venueId, tableNumber, seatNumber, session = null) {
  const { data,error } = await db.from('commander_table_seats').select('*')
    .eq('venue_id',venueId).eq('table_number',tableNumber).eq('seat_number',seatNumber).maybeSingle();
  if(error) throw error;
  if (session && data && (String(data.member_id ?? '') !== String(session.member_id ?? '') || (!session.member_id && data.player_name !== session.player_name))) return null;
  return data;
}

export async function releaseSeatAndNotify(db, { expected, ...context }) {
  if(!expected) return { released:false,reason:'occupancy_missing' };
  const { data,error } = await db.rpc('commander_release_seat_occupancy', {
    p_venue:context.venueId,p_table:context.tableNumber,p_seat:context.seatNumber,p_vacancy:context.vacancyKey,
    p_expected:{member_id:expected.member_id ?? null,player_name:expected.player_name ?? null,seated_at:expected.seated_at ?? null,sms_ready:isSmsConfigured()},
  });
  if(error) throw error;
  if(data?.released) {
    await publishCommittedSeat(context.venueId,data);
    return finishReleasedSeat(db,data,context);
  }
  return data || {released:false,reason:'release_unconfirmed'};
}

async function publishCommittedSeat(venueId, release) {
  await sendVenuePush(venueId,['tables','games',...(release?.seat_call_claim?.claimed ? ['waitlist'] : [])]);
}

export async function endSessionWithSeat(db, session, expected, endedBy) {
  const result = await db.rpc('commander_end_session_with_seat', {
    p_session_id:session.id,p_ended_by:endedBy,p_venue:session.venue_id,
    p_expected:expected ? {member_id:expected.member_id ?? null,player_name:expected.player_name ?? null,seated_at:expected.seated_at ?? null,sms_ready:isSmsConfigured()} : null,
  });
  // Await a bounded server broadcast immediately after the transaction commits,
  // before the caller can start refunds, comps or external SMS work.
  if (!result.error && result.data?.ended_session) await publishCommittedSeat(session.venue_id,result.data.seat_release);
  return result;
}

export async function finishReleasedSeat(db, release, context) {
  if(release?.released) {
    const {seat_call_claim,...summary}=release;
    return {...summary,seat_call:await notifySeatOpened(db,{...context,committedClaim:seat_call_claim})};
  }
  return release || {released:false,reason:'release_unconfirmed'};
}

/** Explicit retry of the original operation reads its committed call receipt;
 * it cannot advance the queue or claim a different/reused chair. */
export async function recoverSeatOpenCall(db, venueId, vacancyKey, staff, req, coordinates = null) {
  const {data:receipt,error}=await db.from('commander_seat_open_calls').select('waitlist_id,called_at,previous_called_at,reason,table_number,seat_number')
    .eq('venue_id',venueId).eq('vacancy_key',vacancyKey).maybeSingle();
  if(error) throw error;
  if(receipt && coordinates && (Number(receipt.table_number)!==Number(coordinates.tableNumber) || Number(receipt.seat_number)!==Number(coordinates.seatNumber))) return {reason:'vacancy_changed',sms_status:'not_called'};
  if(!receipt?.waitlist_id) return {reason:receipt?.reason || 'no_recorded_call',sms_status:'not_called'};
  const {data:row,error:rowError}=await db.from('commander_waitlist').select('*').eq('venue_id',venueId).eq('id',receipt.waitlist_id)
    .eq('status','called').eq('last_called_at',receipt.called_at).maybeSingle();
  if(rowError) throw rowError;
  if(!row) return {reason:'call_changed',sms_status:'not_called'};
  return notifySeatOpened(db,{venueId,tableNumber:receipt.table_number,seatNumber:receipt.seat_number,vacancyKey,staff,req,
    committedClaim:{claimed:true,reason:'recovered_call',entry:{...row,status:'waiting',last_called_at:receipt.previous_called_at,call_count:row.call_count-1},updated_entry:row}});
}
