/**
 * Player Unseat API - Staff-guarded tablet endpoint
 * POST /api/commander/dealer/player-unseat
 *
 * Removes a player from a table. Returns unused time to member balance (Texas mode).
 * Awards auto-comps based on session duration.
 *
 * Body: { session_id } OR { table_number, seat_number, expected_occupancy }
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { readSeatOccupancy, releaseSeatAndNotify, seatRemovalKey, endSessionWithSeat, finishReleasedSeat, recoverSeatOpenCall } from '../../../src/lib/commander/seatOpenCall';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  seatRateComps,
  awardSessionRateComp,
  chooseSeatAward,
  computeSessionBillableDuration,
  hasLegacySessionAutoComp,
} from '../../../src/lib/commander/compRateEarning';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  isTournamentTableRow,
  broadcastTableSync,
} from '../../../src/lib/commander/tableTabletAuth';

const SYNTHETIC_SEAT_ID_RE = /^seat-(\d+)-(\d+)$/i;
const SYNTHETIC_TOURNAMENT_ID_RE = /^tournament-/i;

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/player-unseat');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

      if (req.method !== 'POST') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      // Auth: STAFF - requires valid signed staff session (financial/destructive).
      const caller = await resolveTableTabletCaller(req, res, getSupabase(), { allowDevice: false });
      if (!caller.ok) return;

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { session_id, venue_id } = body;
      let { table_number, seat_number } = body;

      if (!session_id && (!table_number || !seat_number)) {
          return res.status(400).json({
              success: false,
              error: 'Session ID Or Table Number And Seat Number Are Required'
          });
      }

      // Fail-closed venue isolation before ANY DB read or fallback seat clear
      const resolvedVenueId = venue_id !== undefined && venue_id !== null && venue_id !== ''
          ? venue_id
          : caller.venueId;
      if (denyCrossVenue(res, { venue_id: caller.venueId }, { venue_id: resolvedVenueId }, 'Player Unseat')) return;

      // Guard synthetic tablet session IDs ('seat-N-S' / 'tournament-*') before querying
      // UUID column commander_table_sessions.id so Postgres never crashes 500 (22P02).
      const sessionIdStr = session_id != null ? String(session_id).trim() : '';
      const syntheticSeatMatch = SYNTHETIC_SEAT_ID_RE.exec(sessionIdStr);
      const isSyntheticSessionId = Boolean(syntheticSeatMatch || SYNTHETIC_TOURNAMENT_ID_RE.test(sessionIdStr));
      if (syntheticSeatMatch && (!table_number || !seat_number)) {
          table_number = Number(syntheticSeatMatch[1]);
          seat_number = Number(syntheticSeatMatch[2]);
      }

      if (table_number !== undefined && table_number !== null && table_number !== '') {
          const parsedReqTable = parseInt(table_number, 10);
          if (Number.isInteger(parsedReqTable) && parsedReqTable >= 1 && denyWrongDeviceTable(res, caller, parsedReqTable)) return;
      }

      // Coordinates locate a chair, never authorize its current occupant. A
      // delayed/replayed untimed request must retain the UI's original snapshot.
      if (SYNTHETIC_TOURNAMENT_ID_RE.test(sessionIdStr)) return res.status(404).json({success:false,error:'No Active Session Found'});
      const coordinateOnly = !sessionIdStr || isSyntheticSessionId;
      const expected = body.expected_occupancy;
      if (coordinateOnly && (!expected || typeof expected !== 'object' || Array.isArray(expected)
          || !Object.prototype.hasOwnProperty.call(expected,'member_id')
          || !Object.prototype.hasOwnProperty.call(expected,'player_name')
          || typeof expected.seated_at !== 'string' || !Number.isFinite(Date.parse(expected.seated_at)))) {
          return res.status(409).json({success:false,error:'Seat Identity Is Missing. Refresh The Table Before Removing This Player.'});
      }

      try {
          // Find the active session strictly scoped to caller venue
          let session = null;
          if (sessionIdStr && !isSyntheticSessionId) {
              const { data: sessions, error: fetchError } = await getSupabase()
                  .from('commander_table_sessions')
                  .select('*')
                  .eq('venue_id', resolvedVenueId)
                  .in('status', ['active','paused','meal_break','ended'])
                  .eq('id', sessionIdStr)
                  .limit(1);
              if (fetchError) {
                  // Invalid UUID syntax on a non-UUID id cleanly falls through to seat fallback / 404.
                  if (fetchError.code !== '22P02') throw fetchError;
              } else {
                  session = sessions?.[0] || null;
              }
          }

          if (!session) {
              // Fallback: no session record, but seat might still be occupied at THIS venue only
              if (coordinateOnly && table_number && seat_number) {
                  const tNum = parseInt(table_number, 10);
                  const sNum = parseInt(seat_number, 10);
                  if (Number.isInteger(tNum) && tNum >= 1 && Number.isInteger(sNum) && sNum >= 1) {
                      if (denyWrongDeviceTable(res, caller, tNum)) return;
                      const { data: seatRows, error: seatErr } = await getSupabase()
                          .from('commander_table_seats')
                          .select('*')
                          .eq('venue_id', resolvedVenueId)
                          .eq('table_number', tNum)
                          .eq('seat_number', sNum)
                          .eq('status', 'occupied')
                          .limit(1);
                      if (seatErr) throw seatErr;

                      if (seatRows?.[0]) {
                          const seatRow = seatRows[0];
                          if (denyCrossVenue(res, { venue_id: caller.venueId }, seatRow, 'Table Seat')) return;
                          if (String(seatRow.member_id ?? '') !== String(expected.member_id ?? '')
                              || (seatRow.player_name ?? null) !== (expected.player_name ?? null)
                              || !seatRow.seated_at || seatRow.seated_at !== expected.seated_at) {
                              return res.status(409).json({success:false,error:'Seat Changed. Refresh The Table.'});
                          }

                          const release = await releaseSeatAndNotify(getSupabase(), { expected:seatRow, venueId:resolvedVenueId, tableNumber:seatRow.table_number, seatNumber:seatRow.seat_number, vacancyKey:seatRemovalKey(resolvedVenueId,tNum,sNum,expected), staff:caller.staff || caller, req });
                          if (!release.released) return res.status(409).json({ success:false,error:'Seat Changed. Refresh The Table.' });

                          broadcastTableSync({
                              venueId: resolvedVenueId,
                              tableNumber: seatRow.table_number,
                              reason: 'player_unseat',
                          });

                          return res.status(200).json({
                              success: true,
                              data: {
                                  seat_release: release,
                                  session_id: null,
                                  player_name: seatRow.player_name || 'Unknown',
                                  elapsed_minutes: 0,
                                  unused_minutes_returned: 0,
                                  comp_earned: 0,
                              }
                          });
                      }
                  }
              }
              if (coordinateOnly && table_number && seat_number) {
                  const tNum=Number(table_number), sNum=Number(seat_number);
                  const originalKey=seatRemovalKey(resolvedVenueId,tNum,sNum,expected);
                  const empty=await readSeatOccupancy(getSupabase(),resolvedVenueId,tNum,sNum);
                  if(empty?.status==='empty' && empty.vacancy_key===originalKey) return res.status(200).json({success:true,data:{already_ended:true,unused_minutes_returned:0,comp_earned:0,seat_call:await recoverSeatOpenCall(getSupabase(),resolvedVenueId,originalKey,caller.staff || caller,req,{tableNumber:tNum,seatNumber:sNum})}});
              }
              if (coordinateOnly) return res.status(409).json({success:false,error:'Seat Changed. Refresh The Table.'});
              return res.status(404).json({ success: false, error: 'No Active Session Found' });
          }

          if (denyCrossVenue(res, { venue_id: caller.venueId }, session, 'Table Session')) return;
          if (denyWrongDeviceTable(res, caller, session.table_number)) return;

          if (session.status === 'ended') return res.status(200).json({success:true,data:{session_id:session.id,already_ended:true,unused_minutes_returned:0,comp_earned:0,seat_call:await recoverSeatOpenCall(getSupabase(),session.venue_id,session.id,caller.staff || caller,req)}});
          const expectedOccupancy = await readSeatOccupancy(getSupabase(), session.venue_id, session.table_number, session.seat_number, session);
          const now = new Date();
          const totalAllocatedSeconds = ((session.time_allocated_minutes || 0) + (session.time_added_minutes || 0)) * 60;
          // Billing freezes while paused / on meal break: subtract accumulated paused
          // minutes plus any open paused_at span so players are never overcharged.
          const duration = computeSessionBillableDuration(session, now);
          const elapsedSeconds = duration.billableSeconds;
          const unusedSeconds = Math.max(0, totalAllocatedSeconds - elapsedSeconds);
          const unusedMinutes = Math.floor(unusedSeconds / 60);
          const elapsedMinutes = duration.billableMinutes;
          const nowIso = duration.endedAtIso;

          // End the session.
          // 2026-07-28 audit fix: this wrote status='ended' unconditionally, so
          // two concurrent unseats (a double-tapped tablet button is enough)
          // both saw an active session, both ended it, and BOTH ran the
          // time refund and the auto-comp below - the member got the unused
          // minutes back twice and was comped twice for one session. Atomic
          // arithmetic alone does not fix that; the payout has to belong to
          // whichever caller actually performs the active -> ended transition.
          // commander_end_table_session claims that transition
          // (UPDATE ... WHERE status <> 'ended' RETURNING *) and returns NULL
          // to everyone else, so the loser reports the seat as already cleared
          // and pays nothing out.
          const { data: endedResult, error: endError } = await endSessionWithSeat(getSupabase(), session, expectedOccupancy, 'tablet');
          const endedSession = endedResult?.ended_session;

          if (endError) throw endError;
          if (!endedSession || !endedSession.id) {
              return res.status(200).json({
                  success: true,
                  data: {
                      session_id: session.id,
                      player_name: session.player_name || 'Unknown',
                      elapsed_minutes: elapsedMinutes,
                      unused_minutes_returned: 0,
                      comp_earned: 0,
                      already_ended: true
                  }
              });
          }

          // Return unused time to member balance (Texas cash games ONLY - NEVER tournaments)
          // Tournament tables use a one-time seat fee; no time was deducted, so none to return.
          // Fail closed on table lookup error so unverified tables never pay cash time refunds or auto-comps.
          let isTournamentSession = false;
          let tableModeVerified = true;
          if (session.venue_id && session.table_number != null) {
              const { data: tableRow, error: tableErr } = await getSupabase()
                  .from('commander_tables')
                  .select('mode, table_purpose, tournament_id')
                  .eq('table_number', session.table_number)
                  .eq('venue_id', session.venue_id)
                  .maybeSingle();
              if (tableErr) {
                  console.error('[dealer/player-unseat] table lookup failed (failing closed on cash payouts):', tableErr.message || tableErr);
                  tableModeVerified = false;
              } else if (tableRow) {
                  isTournamentSession = isTournamentTableRow(tableRow);
              }
          }
          const cashSessionEligible = !isTournamentSession && tableModeVerified;

          let unusedMinutesReturned = 0;
          const totalFundedMinutes = (session.time_allocated_minutes || 0) + (session.time_added_minutes || 0);
          if (cashSessionEligible && session.member_id && unusedMinutes > 0 && totalFundedMinutes > 0) {
              let refundableUnusedMinutes = unusedMinutes;
              if ((session.time_added_minutes || 0) > 0 && session.started_at) {
                  try {
                      const { data: cashPurchases, error: cashPurchasesErr } = await getSupabase()
                          .from('commander_time_purchases')
                          .select('minutes_purchased')
                          .eq('venue_id', session.venue_id)
                          .eq('member_id', session.member_id)
                          .eq('payment_method', 'cash_at_table')
                          .gte('created_at', session.started_at);
                      if (cashPurchasesErr) {
                          console.error('[dealer/player-unseat] cash_at_table purchase check failed (capping refund to allocated prepaid minutes):', cashPurchasesErr.message || cashPurchasesErr);
                          refundableUnusedMinutes = Math.min(unusedMinutes, Math.max(0, session.time_allocated_minutes || 0));
                      } else if (Array.isArray(cashPurchases) && cashPurchases.length > 0) {
                          const cashAtTableMinutes = cashPurchases.reduce(
                              (sum, r) => sum + Math.max(0, Number(r?.minutes_purchased) || 0),
                              0
                          );
                          const prepaidFundedMinutes = Math.max(0, totalFundedMinutes - cashAtTableMinutes);
                          refundableUnusedMinutes = Math.min(unusedMinutes, prepaidFundedMinutes);
                      }
                  } catch (purchaseCheckErr) {
                      console.error('[dealer/player-unseat] cash_at_table purchase check threw (capping refund to allocated prepaid minutes):', purchaseCheckErr?.message || purchaseCheckErr);
                      refundableUnusedMinutes = Math.min(unusedMinutes, Math.max(0, session.time_allocated_minutes || 0));
                  }
              }
              if (refundableUnusedMinutes > 0) {
                  try {
                      // 2026-07-28 audit fix: was select time_balance_minutes -> add
                      // in JS -> write the sum back, so a concurrent write between
                      // the read and the write was erased.
                      // commander_adjust_member_balances applies
                      // time_balance_minutes = time_balance_minutes + delta in one
                      // statement.
                      const { error: refundError } = await getSupabase()
                          .rpc('commander_adjust_member_balances', {
                              p_member_id: session.member_id,
                              p_comp_delta: 0,
                              p_time_delta: refundableUnusedMinutes,
                              p_earned_delta: 0,
                              p_redeemed_delta: 0
                          });
                      if (refundError) {
                          console.error('[dealer/player-unseat] FAILED to refund unused minutes:', {
                              session_id: session.id,
                              member_id: session.member_id,
                              unused_minutes: refundableUnusedMinutes,
                              error: refundError.message || refundError
                          });
                      } else {
                          unusedMinutesReturned = refundableUnusedMinutes;
                      }
                  } catch (e) {
                      console.warn('Time return failed (non-fatal):', e.message);
                  }
              }
          }

          // Auto-comp: award hourly comps based on play duration (cash games ONLY - NEVER tournaments)
          let compEarned = 0;
          let sessionCompEarned = 0;
          if (cashSessionEligible && session.member_id && session.venue_id && elapsedMinutes > 0) {
              try {
                  const { data: venueSettings, error: venueSettingsErr } = await getSupabase()
                      .from('commander_venue_settings')
                      .select('auto_comp_rate')
                      .eq('venue_id', session.venue_id)
                      .maybeSingle();
                  if (venueSettingsErr) console.error('[dealer/player-unseat] venue settings lookup failed:', venueSettingsErr.message || venueSettingsErr);

                  const rate = parseFloat(venueSettings?.auto_comp_rate || 0);
                  const endedSessionForComps = { ...session, ended_at: nowIso };
                  const rateComps = await seatRateComps(getSupabase(), endedSessionForComps, elapsedMinutes);
                  if (rateComps.error) console.error('[dealer/player-unseat] comp rates lookup failed:', rateComps.error.message || rateComps.error);
                  const seatAward = chooseSeatAward(rateComps, rate, elapsedMinutes);
                  const hourlyRate = seatAward.hourlyRate;
                  if (!rateComps.error && rateComps.session) {
                      sessionCompEarned = await awardSessionRateComp(getSupabase(), endedSessionForComps, rateComps.session);
                  }
                  if (seatAward.amount > 0) {
                      const alreadyAwardedLegacy = await hasLegacySessionAutoComp(getSupabase(), session);
                      if (!alreadyAwardedLegacy) {
                          compEarned = seatAward.amount;
                          if (compEarned > 0) {
                              const { data: compResult, error: compRpcErr } = await getSupabase()
                                  .rpc('commander_txn_award_comp', {
                                      p_member_id: session.member_id,
                                      p_venue_id: session.venue_id,
                                      p_log_amount: compEarned,
                                      p_comp_delta: compEarned,
                                      p_time_delta: 0,
                                      p_earned_delta: compEarned,
                                      p_redeemed_delta: 0,
                                      p_type: 'auto_hourly',
                                      p_reason: hourlyRate ? hourlyRate.reason : `Auto comp: ${elapsedMinutes} min play`,
                                      p_comp_category: 'auto_hourly',
                                      ...(hourlyRate ? { p_notes: `rate:${hourlyRate.rate.id}` } : {}),
                                      p_idempotency_key: `auto-comp:${session.id}`
                                  });

                              if (compRpcErr) {
                                  console.warn('Auto-comp award failed (non-fatal):', compRpcErr.message || compRpcErr);
                                  compEarned = 0;
                              } else if (compResult?.replayed === true) {
                                  compEarned = 0;
                              }
                          }
                      }
                  }
              } catch (e) {
                  console.warn('Auto-comp award failed (non-fatal):', e.message);
              }
          }

          // Billing belongs to the ended session; releasing its chair requires
          // the same occupancy snapshot, and both seat mirrors commit together.
          const release = await finishReleasedSeat(getSupabase(), endedResult?.seat_release, { venueId:session.venue_id, tableNumber:session.table_number, seatNumber:session.seat_number, vacancyKey:session.id, staff:caller.staff || caller, req });

          broadcastTableSync({
              venueId: session.venue_id,
              tableNumber: session.table_number,
              reason: 'player_unseat',
          });

          return res.status(200).json({
              success: true,
              data: {
                  seat_release: release,
                  session_id: session.id,
                  player_name: session.player_name,
                  elapsed_minutes: elapsedMinutes,
                  unused_minutes_returned: unusedMinutesReturned,
                  comp_earned: compEarned,
                  session_comp_earned: sessionCompEarned
              }
          });
      } catch (err) {
          console.warn('Player unseat error:', err?.message || err);
          return res.status(500).json({ success: false, error: 'Failed To Unseat Player' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
