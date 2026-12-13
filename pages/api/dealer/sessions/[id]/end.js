/**
 * End Player Session API
 * POST /api/commander/dealer/sessions/[id]/end
 * 
 * Ends an active table session. Returns unused time back to member's balance.
 * Updates seat status to empty.
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { readSeatOccupancy, endSessionWithSeat, finishReleasedSeat, recoverSeatOpenCall } from '../../../../../src/lib/commander/seatOpenCall';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import {
  seatRateComps,
  awardSessionRateComp,
  chooseSeatAward,
  computeSessionBillableDuration,
  hasLegacySessionAutoComp,
} from '../../../../../src/lib/commander/compRateEarning';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  isTournamentTableRow,
  broadcastTableSync,
} from '../../../../../src/lib/commander/tableTabletAuth';

const SYNTHETIC_SESSION_ID_RE = /^(?:seat-\d+-\d+|tournament-.+)$/i;

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/sessions/[id]/end');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase, { allowDevice: false });
    if (!caller.ok) return;

    const { id } = req.query;
    if (!id || SYNTHETIC_SESSION_ID_RE.test(String(id))) {
      return res.status(400).json({ success: false, error: 'Valid Session ID Is Required' });
    }

    try {
      // Get session (include paused and meal_break sessions so dealers can end them cleanly!)
      const { data: session, error: fetchError } = await supabase
        .from('commander_table_sessions')
        .select('*')
        .eq('id', id)
        .in('status', ['active','paused','meal_break','ended'])
        .maybeSingle();

      if (fetchError) {
        if (fetchError.code === '22P02') {
          return res.status(400).json({ success: false, error: 'Valid Session ID Is Required' });
        }
        console.error('[dealer/sessions/end] session lookup failed:', fetchError.message || fetchError);
        return res.status(500).json({ success: false, error: 'Failed To Load Active Session' });
      }
      if (!session) {
        return res.status(404).json({ success: false, error: 'Active Session Not Found' });
      }

      // 2026-12-08 (F3.10): this compared only when BOTH sides had a venue, so
      // a session row with no venue was open to every room's staff.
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
      const nowIso = duration.endedAtIso;

      // End the session.
      // 2026-07-28 audit fix: this wrote status='ended' unconditionally, so two
      // concurrent end requests both saw an active session, both ended it and
      // BOTH ran the refund and auto-comp below - the member got the unused
      // minutes back twice and was comped twice for one session. Atomic
      // arithmetic alone does not fix that; the payout has to belong to
      // whichever caller actually performs the active -> ended transition.
      // commander_end_table_session claims that transition
      // (UPDATE ... WHERE status <> 'ended' RETURNING *) and returns NULL to
      // everyone else. Explicit repeats read the original call receipt and
      // report already_ended, without paying unused time or comps again.
      const { data: endedResult, error: endError } = await endSessionWithSeat(getSupabase(), session, expectedOccupancy, null);
      const endedSession = endedResult?.ended_session;

      if (endError) throw endError;
      if (!endedSession || !endedSession.id) {
        return res.status(200).json({success:true,data:{session_id:session.id,already_ended:true,unused_minutes_returned:0,comp_earned:0,seat_call:await recoverSeatOpenCall(getSupabase(),session.venue_id,session.id,caller.staff || caller,req)}});
      }

      // Verify table mode before paying out cash-only unused-time refunds or auto-comps.
      // Tournament seats (or tables whose mode cannot be verified due to lookup error)
      // fail closed so tournament play never receives cash time refunds or hourly comps.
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
          console.error('[dealer/sessions/end] table lookup failed (failing closed on cash payouts):', tableErr.message || tableErr);
          tableModeVerified = false;
        } else if (tableRow) {
          isTournamentSession = isTournamentTableRow(tableRow);
        }
      }
      const cashSessionEligible = !isTournamentSession && tableModeVerified;

      // Return unused time to member's balance (cash sessions ONLY - fail closed on tournament/unverified tables).
      // Cap refundable unused minutes to prepaid minutes so unpaid cash_at_table time is never minted into balance.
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
              console.error('[dealer/sessions/end] cash_at_table purchase check failed (capping refund to allocated prepaid minutes):', cashPurchasesErr.message || cashPurchasesErr);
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
            console.error('[dealer/sessions/end] cash_at_table purchase check threw (capping refund to allocated prepaid minutes):', purchaseCheckErr?.message || purchaseCheckErr);
            refundableUnusedMinutes = Math.min(unusedMinutes, Math.max(0, session.time_allocated_minutes || 0));
          }
        }
        if (refundableUnusedMinutes > 0) {
          const { error: refundError } = await getSupabase()
            .rpc('commander_adjust_member_balances', {
              p_member_id: session.member_id,
              p_comp_delta: 0,
              p_time_delta: refundableUnusedMinutes,
              p_earned_delta: 0,
              p_redeemed_delta: 0
            });
          if (refundError) {
            console.error('[dealer/sessions/end] FAILED to refund unused minutes:', {
              session_id: id,
              member_id: session.member_id,
              unused_minutes: refundableUnusedMinutes,
              error: refundError.message || refundError
            });
          } else {
            unusedMinutesReturned = refundableUnusedMinutes;
          }
        }
      }

      // Auto-comp: award hourly comps based on elapsed play time (cash sessions ONLY)
      let compEarned = 0;
      let sessionCompEarned = 0;
      if (cashSessionEligible && session.member_id && session.venue_id) {
        try {
          const { data: venueSettings, error: venueSettingsErr } = await getSupabase()
            .from('commander_venue_settings')
            .select('auto_comp_rate')
            .eq('venue_id', session.venue_id)
            .maybeSingle();
          if (venueSettingsErr) console.error('[dealer/sessions/end] venue settings lookup failed:', venueSettingsErr.message || venueSettingsErr);

          const rate = parseFloat(venueSettings?.auto_comp_rate || 0);
          const elapsedMinutes = duration.billableMinutes;
          const endedSessionForComps = { ...session, ended_at: nowIso };
          // 2026-12-11 (comp-rates-applied): a matching Comp Rate decides the
          // award; with none, the Auto Rake-Back Rate pays as before, under
          // the unified auto-comp key (src/lib/commander/compRateRules.js).
          const rateComps = await seatRateComps(getSupabase(), endedSessionForComps, elapsedMinutes);
          if (rateComps.error) console.error('[dealer/sessions/end] comp rates lookup failed:', rateComps.error.message || rateComps.error);
          const seatAward = chooseSeatAward(rateComps, rate, elapsedMinutes);
          const hourlyRate = seatAward.hourlyRate;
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
                    p_reason: hourlyRate ? hourlyRate.reason : `Auto comp: ${elapsedMinutes} min × $${rate}/hr`,
                    p_comp_category: 'auto_hourly',
                    ...(hourlyRate ? { p_notes: `rate:${hourlyRate.rate.id}` } : {}),
                    p_idempotency_key: `auto-comp:${id}`
                  });

                if (compRpcErr) {
                  console.warn('Auto-comp award error (non-fatal):', compRpcErr.message || compRpcErr);
                  compEarned = 0;
                } else if (compResult?.replayed === true) {
                  // Already comped for this session; do not report it twice.
                  compEarned = 0;
                }
              }
            }
          }
          if (!rateComps.error && rateComps.session) {
            sessionCompEarned = await awardSessionRateComp(getSupabase(), endedSessionForComps, rateComps.session);
          }
        } catch (compErr) {
          console.warn('Auto-comp award error (non-fatal):', compErr);
        }
      }

      const release = await finishReleasedSeat(getSupabase(), endedResult?.seat_release, { venueId:session.venue_id, tableNumber:session.table_number, seatNumber:session.seat_number, vacancyKey:session.id, staff:caller.staff || caller, req });

      broadcastTableSync({
        venueId: session.venue_id,
        tableNumber: session.table_number,
        reason: 'session_ended',
      });

      return res.status(200).json({
        success: true,
        data: {
          seat_release: release,
          session_id: id,
          elapsed_minutes: duration.billableMinutes,
          unused_minutes_returned: unusedMinutesReturned,
          comp_earned: compEarned,
          session_comp_earned: sessionCompEarned
        }
      });
    } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
      console.error('[dealer/sessions/end] error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
