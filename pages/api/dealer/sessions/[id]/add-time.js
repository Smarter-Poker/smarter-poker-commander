/**
 * Add Time to Session API
 * POST /api/commander/dealer/sessions/[id]/add-time
 * 
 * Adds additional minutes to an active session's countdown.
 * Front desk and floor only: a dealer or a paired table tablet is refused.
 * 
 * Body: { minutes: 60 }
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { assertCashTimeAllowed, tablePolicyErrorResponse } from '../../../../../src/lib/commander/tableVenuePolicy';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { refuseIfDayClosed } from '../../../../../src/lib/commander/closedDayGuard';
import { guardCageSecondFactor } from '../../../../../src/lib/commander/auth';
import {
  resolveTableTabletCaller,
  denyTableAddTime,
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
    if (denyTableAddTime(req, res, caller)) return;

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

      // M-13: Refuse time-billing mutations when business day is closed
      if (await refuseIfDayClosed(supabase, res, session.venue_id)) return;

      const rawIdemKey = req.headers?.['x-idempotency-key'] ?? req.body?.idempotency_key;
      let idemKey = null;
      if (rawIdemKey !== undefined && rawIdemKey !== null && String(rawIdemKey).trim() !== '') {
        const trimmedIdem = String(rawIdemKey).trim();
        if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(trimmedIdem)) {
          return res.status(400).json({ success: false, code: 'INVALID_IDEMPOTENCY_KEY', error: 'Invalid Idempotency Key Format' });
        }
        idemKey = trimmedIdem;
      }

      const allowCashAtTable =
        req.body?.allow_cash_at_table === true || req.body?.payment_method === 'cash_at_table';

      // M-13: Enforce cage second-factor before charging cash_at_table (including non-member sessions)
      if ((allowCashAtTable || !session.member_id) && !(await guardCageSecondFactor(req, res, caller.staff))) {
        return;
      }

      if (idemKey) {
        const [priorPurchaseRes, priorAuditRes] = await Promise.all([
          supabase
            .from('commander_time_purchases')
            .select('id, member_id, minutes_purchased, payment_method, idempotency_key')
            .eq('venue_id', session.venue_id)
            .eq('idempotency_key', idemKey)
            .maybeSingle(),
          supabase
            .from('commander_audit_logs')
            .select('id, target_id, metadata')
            .eq('venue_id', session.venue_id)
            .eq('action', 'session_time_added')
            .eq('metadata->>idempotency_key', idemKey)
            .maybeSingle(),
        ]);
        if (priorPurchaseRes.error || priorAuditRes.error) {
          return res.status(503).json({
            success: false,
            code: 'IDEMPOTENCY_UNAVAILABLE',
            error: 'Unable To Verify Idempotency Key',
          });
        }
        const priorAudit = priorAuditRes.data || null;
        const priorPurchase = priorPurchaseRes.data || null;
        if (priorAudit || priorPurchase) {
          const priorMinutes = Number(priorAudit?.metadata?.minutes ?? priorPurchase?.minutes_purchased ?? 0);
          const priorSessionId = priorAudit?.target_id ? String(priorAudit.target_id) : (
            priorPurchase?.member_id && session.member_id && String(priorPurchase.member_id) !== String(session.member_id)
              ? '__mismatch__'
              : String(id)
          );
          if (priorMinutes !== wholeMinutes || priorSessionId !== String(id)) {
            return res.status(409).json({
              success: false,
              code: 'IDEMPOTENCY_CONFLICT',
              error: 'Idempotency Key Already Used With Different Add-Time Parameters',
            });
          }
          const nowReplay = new Date();
          const currentAdded = Number(session.time_added_minutes || 0);
          const totalAllocSec = ((session.time_allocated_minutes || 0) + currentAdded) * 60;
          const pausedSec = (session.total_paused_minutes || 0) * 60
            + (session.paused_at ? Math.max(0, Math.floor((nowReplay - new Date(session.paused_at)) / 1000)) : 0);
          const elapsedSec = Math.max(0, Math.floor((nowReplay - new Date(session.started_at)) / 1000) - pausedSec);
          return res.status(200).json({
            success: true,
            replayed: true,
            data: {
              session_id: id,
              replayed: true,
              minutes_added: wholeMinutes,
              total_added_minutes: currentAdded,
              time_remaining_seconds: Math.max(0, totalAllocSec - elapsedSec),
            },
          });
        }
      }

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

      await assertCashTimeAllowed(supabase, session);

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
      // CRITICAL FINANCIAL FIX:
      //  - On P0001 (insufficient prepaid balance), ONLY fall back to cash_at_table
      //    when staff explicitly passes allow_cash_at_table: true or
      //    payment_method: 'cash_at_table' (and record a commander_audit_logs entry).
      //    Otherwise immediately roll back the added session minutes and refuse 400.
      //  - On P0002 or any other balance deduction error, immediately roll back the
      //    added session minutes (-requestedMinutes) so no free time is ever minted.
      const rollbackAddedMinutes = async (reasonErr) => {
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
              deduct_error: reasonErr?.message || reasonErr,
              rollback_error: rollbackErr.message || rollbackErr,
            });
          }
        } catch (rbThrown) {
          rollbackFailed = true;
          console.error('[CRITICAL][dealer/sessions/add-time] session minutes rollback threw:', rbThrown?.message || rbThrown);
        }
        return rollbackFailed;
      };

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
        } else if (deductError.code === 'P0001') {
          if (!allowCashAtTable) {
            const rollbackFailed = await rollbackAddedMinutes(deductError);
            return res.status(400).json({
              success: false,
              code: 'INSUFFICIENT_TIME_BALANCE',
              error: 'Insufficient Prepaid Time Balance',
              ...(rollbackFailed ? { rollback_failed: true } : {}),
            });
          }
          paymentMethod = 'cash_at_table';
          try {
            let safeStaffId = null;
            let safeUserId = caller.staff?.user_id || caller.staff?.linked_user_id || null;
            if (caller.staffId) {
              const { data: staffRow, error: staffLookupErr } = await supabase
                .from('commander_staff')
                .select('id')
                .eq('id', caller.staffId)
                .maybeSingle();
              if (!staffLookupErr && staffRow?.id) safeStaffId = staffRow.id;
              else if (!safeUserId) safeUserId = caller.staffId;
            }
            const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
              venue_id: session.venue_id,
              staff_id: safeStaffId,
              user_id: safeUserId,
              actor_type: 'staff',
              actor_name: caller.label,
              action: 'time_added_cash_at_table',
              action_category: 'table',
              target_type: 'commander_table_sessions',
              target_id: String(id),
              target_name: session.player_name || null,
              metadata: {
                category_detail: 'billing',
                member_id: session.member_id,
                minutes: requestedMinutes,
                table_number: session.table_number,
                seat_number: session.seat_number,
                payment_method: 'cash_at_table',
              },
            });
            if (auditErr) {
              console.warn('[dealer/sessions/add-time] cash_at_table audit warning:', auditErr.message || auditErr);
            }
          } catch (auditThrown) {
            console.warn('[dealer/sessions/add-time] cash_at_table audit exception:', auditThrown?.message || auditThrown);
          }
        } else if (deductError.code === 'P0002') {
          const rollbackFailed = await rollbackAddedMinutes(deductError);
          return res.status(404).json({
            success: false,
            code: 'MEMBER_NOT_FOUND',
            error: 'Member Not Found For Time Deduction',
            ...(rollbackFailed ? { rollback_failed: true } : {}),
          });
        } else {
          const rollbackFailed = await rollbackAddedMinutes(deductError);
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
            purchased_by: 'dealer',
            created_at: now.toISOString(),
            ...(idemKey ? { idempotency_key: idemKey } : {}),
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

      if (idemKey) {
        try {
          let safeStaffId = null;
          let safeUserId = caller.staff?.user_id || caller.staff?.linked_user_id || null;
          if (caller.staffId) {
            const { data: staffRow, error: staffLookupErr } = await supabase
              .from('commander_staff')
              .select('id')
              .eq('id', caller.staffId)
              .maybeSingle();
            if (!staffLookupErr && staffRow?.id) safeStaffId = staffRow.id;
            else if (!safeUserId) safeUserId = caller.staffId;
          }
          const { error: idemInsErr } = await supabase.from('commander_audit_logs').insert({
            venue_id: session.venue_id,
            staff_id: safeStaffId,
            user_id: safeUserId,
            actor_type: 'staff',
            actor_name: caller.label,
            action: 'session_time_added',
            action_category: 'table',
            target_type: 'commander_table_sessions',
            target_id: String(id),
            target_name: session.player_name || null,
            metadata: {
              idempotency_key: idemKey,
              minutes: requestedMinutes,
              member_id: session.member_id || null,
              payment_method: paymentMethod,
            },
          });
          if (idemInsErr) {
            console.warn('[dealer/sessions/add-time] idempotency audit insert warning:', idemInsErr.message || idemInsErr);
          }
        } catch (idemAuditErr) {
          console.warn('[dealer/sessions/add-time] idempotency audit warning:', idemAuditErr?.message || idemAuditErr);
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
      const policyError = tablePolicyErrorResponse(err);
      if (policyError) return res.status(policyError.status).json(policyError.body);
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
