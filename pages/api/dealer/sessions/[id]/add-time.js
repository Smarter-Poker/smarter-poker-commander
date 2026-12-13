/**
 * Add Time to Session API
 * POST /api/commander/dealer/sessions/[id]/add-time
 * 
 * Adds additional minutes to an active session's countdown.
 * Can be triggered by dealer when player purchases more time,
 * or by the front desk/kiosk.
 * 
 * Body: { minutes: 60 }
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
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
        const key = requireServiceRoleKey('dealer/sessions/[id]/add-time');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF session OR table-locked paired device credential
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
    const caller = await resolveTableTabletCaller(req, res, supabase);
    if (!caller.ok) return;

    const { id } = req.query;
    const { minutes } = req.body || {};

    if (!id || SYNTHETIC_SESSION_ID_RE.test(String(id))) {
      return res.status(400).json({ success: false, error: 'Valid Session ID Is Required' });
    }

    // 2026-12-10 route audit (CMD-F): any positive value was accepted, so one
    // request could add any number of minutes to a seat (recorded as cash at
    // the table when the card could not cover it). The same action through
    // /dealer/session-action takes a whole number from 1 to 720; so does this.
    const wholeMinutes = typeof minutes === 'number' || (typeof minutes === 'string' && /^\d+$/.test(minutes.trim()))
      ? Number(minutes)
      : NaN;
    if (!Number.isInteger(wholeMinutes) || wholeMinutes < 1 || wholeMinutes > 720) {
      return res.status(400).json({ success: false, error: 'Minutes Must Be A Whole Number From 1 To 720' });
    }

    try {
      // Get current session (include paused and meal_break sessions!)
      const { data: session, error: fetchError } = await supabase
        .from('commander_table_sessions')
        .select('*')
        .eq('id', id)
        .in('status', ['active', 'paused', 'meal_break'])
        .maybeSingle();

      if (fetchError) {
        if (fetchError.code === '22P02') {
          return res.status(400).json({ success: false, error: 'Valid Session ID Is Required' });
        }
        console.error('[dealer/sessions/add-time] session lookup failed:', fetchError.message || fetchError);
        return res.status(500).json({ success: false, error: 'Failed To Load Active Session' });
      }
      if (!session) {
        return res.status(404).json({ success: false, error: 'Active Session Not Found' });
      }

      // 2026-12-08 (F3.10): this compared only when BOTH sides had a venue, so
      // a session row with no venue was open to every room's staff.
      if (denyCrossVenue(res, { venue_id: caller.venueId }, session, 'Table Session')) return;
      if (denyWrongDeviceTable(res, caller, session.table_number)) return;

      // TOURNAMENT GUARD: Never add time to tournament sessions
      const { data: tableRow, error: tableErr } = await supabase
        .from('commander_tables')
        .select('mode, table_purpose, tournament_id')
        .eq('venue_id', session.venue_id)
        .eq('table_number', session.table_number)
        .maybeSingle();
      if (tableErr) {
        console.error('[dealer/sessions/add-time] table lookup failed:', tableErr.message || tableErr);
        return res.status(500).json({ success: false, error: 'Failed To Verify Table Mode' });
      }

      if (isTournamentTableRow(tableRow)) {
        return res.status(400).json({
          success: false,
          error: 'Cannot Add Time To Tournament Sessions - Tournaments Pay A One-Time Seat Fee'
        });
      }

      const requestedMinutes = wholeMinutes;

      const { data: newAddedMinutes, error: updateError } = await supabase
        .rpc('commander_adjust_session_added_minutes', {
          p_session_id: id,
          p_delta: requestedMinutes
        });

      if (updateError) throw updateError;

      // Recalculate time remaining (subtract accumulated paused time + active paused_at span)
      const now = new Date();
      const totalAllocatedSeconds = ((session.time_allocated_minutes || 0) + newAddedMinutes) * 60;
      const pausedSeconds = (session.total_paused_minutes || 0) * 60
        + (session.paused_at ? Math.max(0, Math.floor((now - new Date(session.paused_at)) / 1000)) : 0);
      const elapsedSeconds = Math.max(0, Math.floor((now - new Date(session.started_at)) / 1000) - pausedSeconds);
      const timeRemaining = Math.max(0, totalAllocatedSeconds - elapsedSeconds);

      // Deduct from member's prepaid balance if available.
      // CRITICAL FINANCIAL FIX: if commander_adjust_member_balances fails with
      // any non-P0001/P0002 error (or throws), immediately roll back the added
      // session minutes (-requestedMinutes) so no free time is granted on error.
      let paymentMethod = 'cash_at_table';
      if (session.member_id) {
        let deductError = null;
        try {
          const deductRes = await supabase
            .rpc('commander_adjust_member_balances', {
              p_member_id: session.member_id,
              p_comp_delta: 0,
              p_time_delta: -requestedMinutes,
              p_earned_delta: 0,
              p_redeemed_delta: 0
            });
          deductError = deductRes?.error || null;
        } catch (thrownErr) {
          deductError = thrownErr;
        }

        if (!deductError) {
          paymentMethod = 'from_balance';
        } else if (deductError.code !== 'P0001' && deductError.code !== 'P0002') {
          let rollbackFailed = false;
          try {
            const { error: rollbackErr } = await supabase
              .rpc('commander_adjust_session_added_minutes', {
                p_session_id: id,
                p_delta: -requestedMinutes,
              });
            if (rollbackErr) {
              rollbackFailed = true;
              console.error('[CRITICAL][dealer/sessions/add-time] balance deduction failed AND session minutes rollback failed:', {
                session_id: id,
                member_id: session.member_id,
                minutes: requestedMinutes,
                deduct_error: deductError.message || deductError,
                rollback_error: rollbackErr.message || rollbackErr,
              });
            }
          } catch (rbThrown) {
            rollbackFailed = true;
            console.error('[CRITICAL][dealer/sessions/add-time] session minutes rollback threw:', rbThrown?.message || rbThrown);
          }
          return res.status(500).json({
            success: false,
            error: 'Failed To Charge Member Balance For Added Time',
            ...(rollbackFailed ? { rollback_failed: true } : {}),
          });
        }

        // Log the time purchase
        const { error: purchaseLogError } = await supabase
          .from('commander_time_purchases')
          .insert({
            venue_id: session.venue_id,
            member_id: session.member_id,
            minutes_purchased: requestedMinutes,
            payment_method: paymentMethod,
            purchased_by: caller.access === 'device' ? 'tablet' : 'dealer'
          });
        if (purchaseLogError) {
          console.error('[dealer/add-time] FAILED to record time purchase - time was added but no ledger row was written:', {
            session_id: id,
            member_id: session.member_id,
            minutes_purchased: requestedMinutes,
            error: purchaseLogError.message || purchaseLogError
          });
        }
      }

      broadcastTableSync({
        venueId: session.venue_id,
        tableNumber: session.table_number,
        reason: 'session_add_time',
      });

      return res.status(200).json({
        success: true,
        data: {
          session_id: id,
          minutes_added: requestedMinutes,
          total_added_minutes: newAddedMinutes,
          time_remaining_seconds: timeRemaining
        }
      });
    } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
      console.error('[dealer/sessions/add-time] error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
