/**
 * Record Payment for Time Billing Session
 * POST /api/commander/time-billing/sessions/[id]/payment
 * - Works on both PIN-only floor/cage terminals and owner JWT sessions (no redundant Bearer check)
 * - Enforces idempotency_key so retries/double-clicks never double-charge or double-post to cashier
 * - Records payment once in commander_cash_transactions for accurate cage drawer reconciliation
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardWriteStaff, verifyStaffSession } from '../../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { CASH_TX_PAYMENT_METHODS } from '../../../../../src/lib/commander/paymentMethods';
import { refuseIfDayClosed } from '../../../../../src/lib/commander/closedDayGuard';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { hasRole, CASHIER_ROLES } from '../../../../../src/lib/commander/roleGuard';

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
  return { staff: verified.staff, overrideUsed: true };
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

      // Server-side idempotency guard: if this exact payment key was already posted to cashier
      // for this session, return the current session without double-incrementing amount_paid.
      const idemTag = idemKey ? `[IDEM:${idemKey}]` : null;
      if (idemTag) {
        const escapedTag = escapeLikePattern(idemTag);
        const { data: existingTxn, error: idemErr } = await getSupabase()
          .from('commander_cash_transactions')
          .select('id')
          .eq('venue_id', session.venue_id)
          .eq('session_id', id)
          .is('voided_at', null)
          .ilike('notes', `%${escapedTag}%`)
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

      // Optional member balance deductions when paying with Comp Balance or Prepaid Time Balance
      let compDeducted = false;
      let timeMinutesDeducted = 0;

      if (method === 'comp') {
        if (!session.member_id) {
          return res.status(400).json({ success: false, error: 'Member Account Required For Comp Payment' });
        }
        const { error: compErr } = await getSupabase().rpc('commander_txn_award_comp', {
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
          p_notes: notes || `Applied To Table ${session.table_number || '-'} Seat ${session.seat_number || '-'}`,
          p_idempotency_key: idemKey ? `tb_comp:${idemKey}` : null,
        });
        if (compErr) {
          if (compErr.code === 'P0001') {
            return res.status(400).json({ success: false, error: 'Insufficient Comp Balance' });
          }
          console.warn('Time payment comp deduction error:', compErr);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }
        compDeducted = true;
      } else if (method === 'time_balance') {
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
        const minutesNeeded = Math.max(1, Math.ceil((parsedAmount / rate) * 60));
        const { error: timeErr } = await getSupabase().rpc('commander_adjust_member_balances', {
          p_member_id: session.member_id,
          p_comp_delta: 0,
          p_time_delta: -minutesNeeded,
          p_earned_delta: 0,
          p_redeemed_delta: 0,
        });
        if (timeErr) {
          if (timeErr.code === 'P0001') {
            return res.status(400).json({ success: false, error: 'Insufficient Prepaid Time Balance' });
          }
          console.warn('Time payment balance deduction error:', timeErr);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }
        timeMinutesDeducted = minutesNeeded;
      }

      // Atomically increment amount_paid on the session
      const { data: updated, error } = await getSupabase()
        .rpc('commander_adjust_table_session_payment', {
          p_session_id: id,
          p_delta: parsedAmount,
        });

      if (error || !updated) {
        // Roll back any deducted member balance so failed RPC never leaks player funds
        if (compDeducted && session.member_id) {
          try {
            await getSupabase().rpc('commander_txn_award_comp', {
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
              p_notes: `ROLLBACK:${idemKey || id}`,
              p_idempotency_key: idemKey ? `tb_comp_rb:${idemKey}` : null,
            });
          } catch (rbErr) {
            console.warn('Comp rollback failed:', rbErr?.message || rbErr);
          }
        }
        if (timeMinutesDeducted > 0 && session.member_id) {
          try {
            await getSupabase().rpc('commander_adjust_member_balances', {
              p_member_id: session.member_id,
              p_comp_delta: 0,
              p_time_delta: timeMinutesDeducted,
              p_earned_delta: 0,
              p_redeemed_delta: 0,
            });
          } catch (rbErr) {
            console.warn('Prepaid time rollback failed:', rbErr?.message || rbErr);
          }
        }
        if (error) {
          if (error.code === 'P0002') return res.status(404).json({ success: false, error: 'Session Not Found' });
          console.warn('Payment error:', error);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }
        return res.status(404).json({ success: false, error: 'Session Not Found' });
      }

      // Map 'time_balance' to valid CHECK-constraint value ('other') with structured [TIME_BALANCE] tag
      // so the cashier ledger insert NEVER violates Postgres 23514 or breaks idempotency lookups.
      const dbPaymentMethod = method === 'time_balance' ? 'other' : method;
      const noteParts = [
        method === 'time_balance' ? '[TIME_BALANCE]' : null,
        `Time Billing Payment (${method.replace('_', ' ').toUpperCase()})`,
        notes ? String(notes).trim() : null,
        idemTag,
      ].filter(Boolean);

      let cashierTransactionId = null;
      const { data: cashRow, error: cashErr } = await getSupabase()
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
          notes: noteParts.join(' | '),
        })
        .select('id')
        .maybeSingle();

      if (cashErr) {
        console.warn('Cashier reconciliation insert warning:', cashErr?.message || cashErr);
      } else if (cashRow?.id) {
        cashierTransactionId = cashRow.id;
      }

      return res.status(200).json({
        success: true,
        data: updated,
        replayed: false,
        payment_method: method,
        cashier_transaction_id: cashierTransactionId,
      });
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
