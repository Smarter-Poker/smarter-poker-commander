/**
 * Record Payment for Time Billing Session
 * POST /api/commander/time-billing/sessions/[id]/payment
 * - Works on both PIN-only floor/cage terminals and owner JWT sessions (no redundant Bearer check)
 * - Enforces idempotency_key so retries/double-clicks never double-charge or double-post to cashier
 * - Records payment once in commander_cash_transactions for accurate cage drawer reconciliation
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardCageSecondFactor, guardWriteStaff, verifyStaffSession } from '../../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { CASH_TX_PAYMENT_METHODS } from '../../../../../src/lib/commander/paymentMethods';
import { refuseIfDayClosed } from '../../../../../src/lib/commander/closedDayGuard';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { hasRole, CASHIER_ROLES } from '../../../../../src/lib/commander/roleGuard';
import { recordFinancialRollbackFailure } from '../../../../../src/lib/commander/rollbackAudit';
import { stripMemberTags } from '../../../../../src/lib/commander/cashMemberTag';
import {
  checkExpiredIdStop, recordExpiredIdOverride, withIdExpiredOverrideMarker, OVERRIDE_NOT_RECORDED,
} from '../../../../../src/lib/commander/expiredIdStop';

function escapeLikePattern(str) {
  return String(str || '').replace(/[\\%_]/g, '\\$&');
}

async function resolveVerifiedActor(req, terminalStaff) {
  const rawOverride = req.headers['x-staff-override'] || req.body?.override_staff_session;
  if (!rawOverride) {
    return { staff: terminalStaff, overrideUsed: false };
  }
  const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
  const verified = await verifyStaffSession({ headers: { 'x-staff-session': serialized } });
  if (!verified?.staff) {
    return { error: { status: 403, message: 'Invalid Or Expired Staff Override Session' } };
  }
  if (terminalStaff && terminalStaff !== true
      && terminalStaff.venue_id !== undefined && terminalStaff.venue_id !== null
      && String(verified.staff.venue_id) !== String(terminalStaff.venue_id)) {
    return { error: { status: 403, message: 'Override Staff Is Not Authorized For This Venue' } };
  }
  return { staff: verified.staff, overrideUsed: true, receiptAuthorization: verified.receiptAuthorization };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('time-billing/sessions/[id]/payment');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_METHODS = CASH_TX_PAYMENT_METHODS
  .filter((m) => m === 'cash' || m === 'card' || m === 'comp')
  .concat('time_balance');
const MAX_PAYMENT_AMOUNT = 100000;
const MAX_NOTES_LENGTH = 500;

// Auth: STAFF_WRITE - accepts PIN-authenticated staff terminals and owner JWT sessions
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = await guardWriteStaff(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    // Cage money asks for the second factor when the role's policy row is ON
    // (all Commander rows installed OFF; matching cashier/fills/buyin/checkout).
    if (!(await guardCageSecondFactor(req, res, staff))) return;

    try {
      const { id } = req.query;
      if (!id) {
        return res.status(400).json({ success: false, error: 'Session ID Required' });
      }

      const {
        amount,
        payment_method = 'cash',
        idempotency_key,
        notes,
      } = req.body || {};

      const parsedAmount = Number(amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > MAX_PAYMENT_AMOUNT) {
        return res.status(400).json({ success: false, error: 'Valid Payment Amount Required' });
      }

      const method = VALID_METHODS.includes(payment_method) ? payment_method : 'cash';
      const idemKey = typeof idempotency_key === 'string' && idempotency_key.trim()
        ? idempotency_key.trim().replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 120)
        : null;
      // 2026-12-10 (CMD-I): a payment without a key had no protection at all
      // against a double submit. The Time Billing screen (the only sender)
      // makes one per payment, so a key is required.
      if (!idemKey) {
        return res.status(400).json({ success: false, error: 'Payment Reference Required' });
      }

      // Load session and verify venue ownership
      const { data: session, error: sessionErr } = await getSupabase()
        .from('commander_table_sessions')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (sessionErr) {
        console.warn('Payment session lookup error:', sessionErr);
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }
      if (!session) return res.status(404).json({ success: false, error: 'Session Not Found' });

      if (denyCrossVenue(res, staff, session, 'Session')) {
        return;
      }
      // No time billing writes into a business day Close Day has filed (O-6).
      if (await refuseIfDayClosed(getSupabase(), res, session.venue_id)) return;

      // Derive actor exclusively from verified staff session or signed override (never raw req.body)
      const resolvedActor = await resolveVerifiedActor(req, staff);
      if (resolvedActor.error) {
        return res.status(resolvedActor.error.status).json({ success: false, error: resolvedActor.error.message });
      }
      const actorStaff = resolvedActor.staff;
      // 2026-12-10 route audit (CMD-B): this takes a payment into the drawer,
      // or pays the session out of the member's comp balance or prepaid
      // minutes, and it answered any staff session. Time Billing is a cage
      // screen (owner, manager, dual rate, cashier), so the route asks for the
      // roles that may take cage money. The role judged is the person who
      // approved when a PIN override is sent, as for the cage.
      if (!hasRole(actorStaff, CASHIER_ROLES)) {
        return res.status(403).json({ success: false, error: 'Taking A Time Billing Payment Is Not Available For Your Role' });
      }
      const actorId = actorStaff && actorStaff !== true ? actorStaff.id : null;
      const actorName = (actorStaff && actorStaff !== true ? actorStaff.display_name : null) || 'Staff';
      const employeeName = staff && staff !== true ? staff.display_name : null;
      const authorizedBy = ['pin_override', 'badge_override'].includes(resolvedActor.receiptAuthorization) ? actorName : null;


      // Legacy replay: a payment posted before the 2026-12-10 claim carries its
      // key only in its notes. A retry of one of those answers from it.
      const idemTag = `[IDEM:${idemKey}]`;
      {
        const escapedTag = escapeLikePattern(idemTag);
        const { data: existingTxn, error: idemErr } = await getSupabase()
          .from('commander_cash_transactions')
          .select('id')
          .eq('venue_id', session.venue_id)
          .eq('session_id', id)
          .is('voided_at', null)
          .ilike('notes', `%${escapedTag}%`)
          .limit(1)
          .maybeSingle();

        if (idemErr) {
          console.warn('Payment idempotency lookup error:', idemErr);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }

        if (existingTxn) {
          return res.status(200).json({
            success: true,
            data: session,
            replayed: true,
            cashier_transaction_id: existingTxn.id,
          });
        }
      }

      // Prepaid minutes are worked out before the claim, so the ledger row can
      // name them: a void gives back the minutes that were taken, not a guess
      // from whatever the rate is by then (commander_void_session_payment).
      let minutesNeeded = 0;
      if (method === 'time_balance') {
        if (!session.member_id) {
          return res.status(400).json({ success: false, error: 'Member Account Required For Prepaid Time Payment' });
        }
        let rate = Number(session.rate_per_hour);
        if (!Number.isFinite(rate) || rate <= 0) {
          const { data: settings, error: settingsErr } = await getSupabase()
            .from('commander_venue_settings')
            .select('time_billing_rate')
            .eq('venue_id', session.venue_id)
            .maybeSingle();
          if (settingsErr) {
            console.error('[time-billing/payment] venue settings lookup failed:', settingsErr.message || settingsErr);
            return res.status(500).json({ success: false, error: 'Failed To Load Time Billing Rate' });
          }
          rate = Number(settings?.time_billing_rate) || 0;
        }
        if (rate <= 0) {
          return res.status(400).json({ success: false, error: 'Configure Hourly Time Rate Before Deducting Prepaid Time' });
        }
        minutesNeeded = Math.max(1, Math.ceil((parsedAmount / rate) * 60));
      }

      // 2026-12-10 route audit (CMD-I): the guard above was look then write,
      // so two submits with one key both passed it and both deducted prepaid
      // time and both added to amount_paid. The payment now CLAIMS its key
      // first: its cage ledger row is inserted with idempotency_key, which
      // commander_cash_transactions_idempotency_key_uidx makes unique, before
      // any balance moves. The second submit's insert is refused (23505) and
      // it answers from the first one's row. The key is scoped to the room
      // and the session so another room's key can never collide.
      const claimKey = `tb_pay:${session.venue_id}:${id}:${idemKey}`;
      const dbPaymentMethod = method === 'time_balance' ? 'other' : method;
      const noteParts = [
        method === 'time_balance' ? '[TIME_BALANCE]' : null,
        // The void reads the minutes from this exact text.
        `Time Billing Payment (${method.replace('_', ' ').toUpperCase()})${minutesNeeded > 0 ? ` ${minutesNeeded} Minutes` : ''}`,
        // The member is carried by session_id (title31.resolveLinkedMembers
        // reads the session's member). A [MEMBER:] tag typed into the note
        // would outrank it, so it is removed: only cashMemberTag.js places one.
        notes ? stripMemberTags(notes).slice(0, MAX_NOTES_LENGTH) || null : null,
        idemTag,
      ].filter(Boolean);

      // Expired-ID stop for Title 31 cash (2026-12-22, expiredIdStop.js), before
      // any write. The session's member is the member this row belongs to.
      const idStop = await checkExpiredIdStop(getSupabase(), {
        venueId: session.venue_id, memberId: session.member_id || null, type: 'time_purchase',
        paymentMethods: [dbPaymentMethod], body: req.body, approvingStaff: actorStaff,
        recordedKey: claimKey,
      });
      if (!idStop.ok) return res.status(idStop.status).json({ success: false, code: idStop.code, error: idStop.message });
      let rowNotes = noteParts.join(' | ');
      if (idStop.override) {
        if (!(await recordExpiredIdOverride(idStop.override, {
          venueId: session.venue_id, amount: parsedAmount, type: 'time_purchase', operationKey: claimKey, route: 'time_billing_payment', req,
        }))) {
          return res.status(OVERRIDE_NOT_RECORDED.status).json({ success: false, code: OVERRIDE_NOT_RECORDED.code, error: OVERRIDE_NOT_RECORDED.message });
        }
        rowNotes = withIdExpiredOverrideMarker(rowNotes);
      }

      const { data: claimRow, error: claimErr } = await getSupabase()
        .from('commander_cash_transactions')
        .insert({
          venue_id: session.venue_id,
          session_id: id,
          player_name: session.player_name,
          table_number: session.table_number || null,
          seat_number: session.seat_number || null,
          type: 'time_purchase',
          amount: parsedAmount,
          chip_count: parsedAmount,
          payment_method: dbPaymentMethod,
          processed_by: actorId,
          notes: rowNotes,
          idempotency_key: claimKey,
        })
        .select('id')
        .maybeSingle();

      if (claimErr) {
        if (claimErr.code === '23505') {
          const { data: claimed, error: claimedErr } = await getSupabase()
            .from('commander_cash_transactions')
            .select('id')
            .eq('idempotency_key', claimKey)
            .maybeSingle();
          if (claimedErr) console.warn('Payment claim lookup error:', claimedErr.message || claimedErr);
          return res.status(200).json({
            success: true,
            data: session,
            replayed: true,
            cashier_transaction_id: claimed?.id || null,
          });
        }
        console.warn('Payment claim insert error:', claimErr?.message || claimErr);
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }
      const cashierTransactionId = claimRow?.id || null;

      // A payment that fails after its claim never took money: its ledger
      // row is removed so the drawer does not count it and the same key can
      // be retried.
      const releaseClaim = async () => {
        try {
          const { error: relError } = await getSupabase()
            .from('commander_cash_transactions')
            .delete()
            .eq('idempotency_key', claimKey);
          if (relError) console.warn('Payment claim release failed:', relError.message || relError);
        } catch (relErr) {
          console.warn('Payment claim release failed:', relErr?.message || relErr);
        }
      };

      // Optional member balance deductions when paying with Comp Balance or Prepaid Time Balance
      let compDeducted = false;
      let compRedeemLogId = null;
      let timeMinutesDeducted = 0;
      // 2026-12-10 (CMD-J): every RETURNED error released the claim, but an
      // exception thrown between the claim and the end (a dropped connection
      // inside a call, a bug) left it in place, so a retry answered "already
      // recorded" for a payment that never took money. Each money step now
      // records whether it is not started, in flight (outcome unknown) or
      // committed, and the catch below settles from that: nothing committed
      // releases the claim; a committed deduction with no payment is returned
      // and then released; an outcome that cannot be known keeps the claim,
      // because releasing it could let a retry take the money twice.
      let deductionState = 'none';
      let paymentState = 'none';

      const returnDeduction = async () => {
        let rollbackFailed = false;
        if (compDeducted && session.member_id) {
          try {
            const { error: compRollbackError } = await getSupabase().rpc('commander_txn_award_comp', {
              p_member_id: session.member_id,
              p_venue_id: session.venue_id,
              p_log_amount: parsedAmount,
              p_comp_delta: parsedAmount,
              p_time_delta: 0,
              p_earned_delta: 0,
              p_redeemed_delta: -parsedAmount,
              p_type: 'void',
              p_reason: `Rollback Failed Time Payment (Session ${String(id).slice(0, 8)})`,
              p_authorized_by: actorName,
              p_authorized_pin: Boolean(resolvedActor.overrideUsed),
              p_processed_by: actorId,
              p_comp_category: 'free_time',
              p_notes: compRedeemLogId
                ? `VOID-REF:${compRedeemLogId} | ROLLBACK:${idemKey || id}`
                : `ROLLBACK:${idemKey || id}`,
              p_idempotency_key: compRedeemLogId
                ? `void:${compRedeemLogId}`
                : `rollback:${idemKey || id}`,
            });
            if (compRollbackError) {
              rollbackFailed = true;
              await recordFinancialRollbackFailure(getSupabase(), {
                route: 'time-billing/sessions/[id]/payment',
                action: 'time_payment_comp_rollback_failed',
                venueId: session.venue_id,
                staffId: actorId,
                actorName,
                memberId: session.member_id,
                sessionId: id,
                amount: parsedAmount,
                idempotencyKey: idemKey,
                error: compRollbackError,
              });
            }
          } catch (rbErr) {
            rollbackFailed = true;
            await recordFinancialRollbackFailure(getSupabase(), {
              route: 'time-billing/sessions/[id]/payment',
              action: 'time_payment_comp_rollback_failed',
              venueId: session.venue_id,
              staffId: actorId,
              actorName,
              memberId: session.member_id,
              sessionId: id,
              amount: parsedAmount,
              idempotencyKey: idemKey,
              error: rbErr,
            });
          }
        }
        if (timeMinutesDeducted > 0 && session.member_id) {
          try {
            const { error: timeRollbackError } = await getSupabase().rpc('commander_adjust_member_balances', {
              p_member_id: session.member_id,
              p_comp_delta: 0,
              p_time_delta: timeMinutesDeducted,
              p_earned_delta: 0,
              p_redeemed_delta: 0,
            });
            if (timeRollbackError) {
              rollbackFailed = true;
              await recordFinancialRollbackFailure(getSupabase(), {
                route: 'time-billing/sessions/[id]/payment',
                action: 'time_payment_prepaid_rollback_failed',
                venueId: session.venue_id,
                staffId: actorId,
                actorName,
                memberId: session.member_id,
                sessionId: id,
                minutes: timeMinutesDeducted,
                idempotencyKey: idemKey,
                error: timeRollbackError,
              });
            }
          } catch (rbErr) {
            rollbackFailed = true;
            await recordFinancialRollbackFailure(getSupabase(), {
              route: 'time-billing/sessions/[id]/payment',
              action: 'time_payment_prepaid_rollback_failed',
              venueId: session.venue_id,
              staffId: actorId,
              actorName,
              memberId: session.member_id,
              sessionId: id,
              minutes: timeMinutesDeducted,
              idempotencyKey: idemKey,
              error: rbErr,
            });
          }
        }
        // Returned once: a second call (the catch below) must not credit again.
        compDeducted = false;
        compRedeemLogId = null;
        timeMinutesDeducted = 0;
        return { rollbackFailed };
      };

      try {

        if (method === 'comp') {
          if (!session.member_id) {
            await releaseClaim();
            return res.status(400).json({ success: false, error: 'Member Account Required For Comp Payment' });
          }
          deductionState = 'pending';
          const { data: compDeductData, error: compErr } = await getSupabase().rpc('commander_txn_award_comp', {
            p_member_id: session.member_id,
            p_venue_id: session.venue_id,
            p_log_amount: -parsedAmount,
            p_comp_delta: -parsedAmount,
            p_time_delta: 0,
            p_earned_delta: 0,
            p_redeemed_delta: parsedAmount,
            p_type: 'redeem',
            p_reason: `Time Billing Payment (Session ${String(id).slice(0, 8)})`,
            p_authorized_by: actorName,
            p_authorized_pin: Boolean(resolvedActor.overrideUsed),
            p_processed_by: actorId,
            p_comp_category: 'free_time',
            p_notes: (notes ? String(notes).slice(0, MAX_NOTES_LENGTH) : '') || `Applied To Table ${session.table_number || '-'} Seat ${session.seat_number || '-'}`,
            // Bound to this payment's claim row: a retry after a failed attempt
            // (claim released, comp returned) gets a new claim and deducts again
            // instead of replaying the returned deduction.
            p_idempotency_key: `tb_comp:${cashierTransactionId || claimKey}`,
          });
          if (compErr) {
            deductionState = 'none';
            await releaseClaim();
            if (compErr.code === 'P0001') {
              return res.status(400).json({ success: false, error: 'Insufficient Comp Balance' });
            }
            console.warn('Time payment comp deduction error:', compErr);
            return res.status(500).json({ success: false, error: 'Internal Server Error' });
          }
          compRedeemLogId = compDeductData?.transaction?.id || compDeductData?.id || null;
          compDeducted = true;
          deductionState = 'committed';
        } else if (method === 'time_balance') {
          deductionState = 'pending';
          const { error: timeErr } = await getSupabase().rpc('commander_adjust_member_balances', {
            p_member_id: session.member_id,
            p_comp_delta: 0,
            p_time_delta: -minutesNeeded,
            p_earned_delta: 0,
            p_redeemed_delta: 0,
          });
          if (timeErr) {
            deductionState = 'none';
            await releaseClaim();
            if (timeErr.code === 'P0001') {
              return res.status(400).json({ success: false, error: 'Insufficient Prepaid Time Balance' });
            }
            console.warn('Time payment balance deduction error:', timeErr);
            return res.status(500).json({ success: false, error: 'Internal Server Error' });
          }
          timeMinutesDeducted = minutesNeeded;
          deductionState = 'committed';
        }

        // Atomically increment amount_paid on the session
        paymentState = 'pending';
        const { data: updated, error } = await getSupabase()
          .rpc('commander_adjust_table_session_payment', {
            p_session_id: id,
            p_delta: parsedAmount,
          });
        paymentState = (error || !updated) ? 'none' : 'committed';

        if (error || !updated) {
          // Roll back any deducted member balance so failed RPC never leaks player funds
          const { rollbackFailed } = await returnDeduction();
          await releaseClaim();
          if (rollbackFailed) {
            return res.status(500).json({
              success: false,
              rollback_failed: true,
              error: 'Payment Failed And Member Balance Rollback Could Not Be Confirmed. Supervisor Reconciliation Required.',
            });
          }
          if (error) {
            if (error.code === 'P0002') return res.status(404).json({ success: false, error: 'Session Not Found' });
            console.warn('Payment error:', error);
            return res.status(500).json({ success: false, error: 'Internal Server Error' });
          }
          return res.status(404).json({ success: false, error: 'Session Not Found' });
        }

        return res.status(200).json({
          success: true,
          data: updated,
          replayed: false,
          payment_method: method,
          cashier_transaction_id: cashierTransactionId,
          receipt_attribution: {
            employee_name: employeeName || actorName,
            authorized_by: authorizedBy,
          },
        });
      } catch (thrown) {
        let rollbackFailed = false;
        if (paymentState === 'none' && deductionState !== 'pending') {
          if (deductionState === 'committed') {
            ({ rollbackFailed } = await returnDeduction());
          }
          await releaseClaim();
        } else if (paymentState !== 'committed') {
          console.warn('Payment outcome unknown after an exception; claim kept:', claimKey);
        }
        if (rollbackFailed) {
          return res.status(500).json({
            success: false,
            rollback_failed: true,
            error: 'Payment Failed And Member Balance Rollback Could Not Be Confirmed. Supervisor Reconciliation Required.',
          });
        }
        throw thrown;
      }
    } catch (err) {
      console.warn('Payment error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
