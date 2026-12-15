/**
 * Kiosk Buy Time API
 * POST /api/commander/kiosk/buy-time
 * 
 * Adds purchased time to a member's time_balance_minutes.
 * Logs the purchase in commander_time_purchases.
 * 
 * Body: { member_id, minutes, amount, payment_method }
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { checkMemoryRateLimit } from '../../../src/lib/commander/rateLimit';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { openPinGate } from '../../../src/lib/commander/pinGuessBudget';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { recordFinancialRollbackFailure } from '../../../src/lib/commander/rollbackAudit';
import { checkMemberScanEligibility } from '../../../src/lib/commander/memberQrLookup';
import { emitBlockedScanSecurityAlert } from '../../../src/lib/commander/blockedScanAlert';

const MIN_PURCHASE_MINUTES = 15;
const MAX_PURCHASE_MINUTES = 720;
const MAX_PAYMENT_AMOUNT = 10000;
const recentCreditTransfers = new Map();
const CREDIT_TRANSFER_IDEMPOTENCY_TTL_MS = 15 * 60_000;
// The kiosk prices a purchase at the room's Time Billing Rate (Settings), and
// at 12 an hour when the room has not set one (pages/commander/kiosk.js).
const KIOSK_DEFAULT_RATE_PER_HOUR = 12;

/** The kiosk's own price formula, so the server and the screen agree to the cent. */
export function kioskTimePrice(minutes, ratePerHour) {
  return Math.max(1, Math.round((minutes / 60) * ratePerHour * 100) / 100);
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('kiosk/buy-time');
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

    // Staff auth: kiosk devices must present an HMAC-signed staff session.
    const _staff = await guardStaff(req, res);
    if (!_staff) return;

    // Rate limit: 10 purchases per minute per IP (kiosk device)
    const fwd = req.headers['x-forwarded-for'];
    const ip = fwd ? fwd.split(',')[0].trim() : req.socket?.remoteAddress || '0';
    const rl = checkMemoryRateLimit(`kiosk:${ip}`, 10, 60000);
    if (!rl.allowed) { return res.status(429).json({ success: false, error: 'Too Many Requests' }); }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const {
      member_id,
      minutes,
      amount,
      payment_method,
      staff_pin,
      use_member_credit,
      idempotency_key
    } = body;

    // Strict positive integer minutes validation (15..720) — rejects 0.5, negative, or unbounded values
    const rawMinutes = typeof minutes === 'string' && !/^\d+$/.test(minutes.trim())
      ? NaN
      : Number(minutes);
    if (!member_id || !Number.isInteger(rawMinutes) || rawMinutes < MIN_PURCHASE_MINUTES || rawMinutes > MAX_PURCHASE_MINUTES) {
      return res.status(400).json({
        success: false,
        error: `Member ID And Whole Minutes Between ${MIN_PURCHASE_MINUTES} And ${MAX_PURCHASE_MINUTES} Are Required`
      });
    }
    const purchasedMinutes = rawMinutes;

    const idempotencyKey = typeof idempotency_key === 'string' && idempotency_key.trim()
      ? idempotency_key.trim().slice(0, 200)
      : null;

    if (!idempotencyKey) {
      return res.status(400).json({
        success: false,
        error: 'Idempotency Key Is Required'
      });
    }

    const isCreditTransfer = use_member_credit === true || payment_method === 'member_credit';

    try {
      // Get current member
      const { data: member, error: fetchError } = await getSupabase()
        .from('commander_members')
        .select('id, venue_id, user_id, time_balance_minutes, first_name, last_name, membership_status, membership_active, notes')
        .eq('id', member_id)
        .maybeSingle();

      if (fetchError) throw fetchError;
      if (!member) {
        return res.status(404).json({ success: false, error: 'Member Not Found' });
      }

      // Fail-closed venue scoping: a kiosk may only sell time to members of its own venue.
      if (denyCrossVenue(res, _staff, member, 'Member')) return;

      // Unified fail-closed compliance gate: banned, suspended, note-tag & DB self-exclusion
      const elig = await checkMemberScanEligibility(getSupabase(), {
        member,
        venueId: member.venue_id,
      });
      if (!elig.ok) {
        if (elig.code === 'MEMBER_BANNED' || elig.code === 'SELF_EXCLUDED') {
          await emitBlockedScanSecurityAlert(getSupabase(), {
            venueId: member.venue_id,
            code: elig.code,
            memberName: [member.first_name, member.last_name].filter(Boolean).join(' ').trim(),
            memberId: member.id,
            doorLabel: 'Kiosk Buy Time',
          });
        }
        return res.status(elig.status).json({
          success: false,
          code: elig.code,
          error: elig.error,
        });
      }

      const currentBalance = member.time_balance_minutes || 0;

      // Is the buyer currently seated (including paused/meal_break)?
      const { data: activeSession, error: sessErr } = await getSupabase()
        .from('commander_table_sessions')
        .select('id, time_added_minutes')
        .eq('venue_id', member.venue_id)
        .eq('member_id', member_id)
        .in('status', ['active', 'paused', 'meal_break'])
        .limit(1);

      if (sessErr) throw sessErr;
      const isSeated = activeSession?.length > 0;

      // Mode 1: Transfer already-paid member time credit onto their active seat (zero free time minted)
      if (isCreditTransfer) {
        const transferScopeKey = `${member.venue_id}:${member.id}:${idempotencyKey}`;
        const prevTransfer = recentCreditTransfers.get(transferScopeKey);
        if (prevTransfer && Date.now() - prevTransfer.at <= CREDIT_TRANSFER_IDEMPOTENCY_TTL_MS) {
          return res.status(200).json({
            success: true,
            data: {
              ...prevTransfer.payload,
              replayed: true,
            },
          });
        }
        if (!isSeated) {
          return res.status(400).json({
            success: false,
            error: 'Member Must Be Seated To Transfer Prepaid Card Time'
          });
        }
        if (currentBalance < purchasedMinutes) {
          return res.status(400).json({
            success: false,
            error: 'Insufficient Prepaid Time Balance On Member Card'
          });
        }

        const { error: deductError } = await getSupabase()
          .rpc('commander_adjust_member_balances', {
            p_member_id: member.id,
            p_comp_delta: 0,
            p_time_delta: -purchasedMinutes,
            p_earned_delta: 0,
            p_redeemed_delta: 0
          });

        if (deductError) {
          if (deductError.code === 'P0001') {
            return res.status(400).json({ success: false, error: 'Insufficient Prepaid Time Balance On Member Card' });
          }
          throw deductError;
        }

        const { error: addErr } = await getSupabase()
          .rpc('commander_adjust_session_added_minutes', {
            p_session_id: activeSession[0].id,
            p_delta: purchasedMinutes
          });

        if (addErr) {
          // Roll back the deducted balance if the session credit failed
          let rollbackFailed = false;
          try {
            const { error: rollbackError } = await getSupabase().rpc('commander_adjust_member_balances', {
              p_member_id: member.id,
              p_comp_delta: 0,
              p_time_delta: purchasedMinutes,
              p_earned_delta: 0,
              p_redeemed_delta: 0
            });
            if (rollbackError) {
              rollbackFailed = true;
              await recordFinancialRollbackFailure(getSupabase(), {
                route: 'kiosk/buy-time',
                action: 'kiosk_credit_transfer_rollback_failed',
                venueId: member.venue_id,
                staffId: _staff?.id || null,
                actorName: _staff?.display_name || null,
                memberId: member.id,
                sessionId: activeSession[0].id,
                minutes: purchasedMinutes,
                idempotencyKey,
                error: rollbackError,
              });
            }
          } catch (rbErr) {
            rollbackFailed = true;
            await recordFinancialRollbackFailure(getSupabase(), {
              route: 'kiosk/buy-time',
              action: 'kiosk_credit_transfer_rollback_failed',
              venueId: member.venue_id,
              staffId: _staff?.id || null,
              actorName: _staff?.display_name || null,
              memberId: member.id,
              sessionId: activeSession[0].id,
              minutes: purchasedMinutes,
              idempotencyKey,
              error: rbErr,
            });
          }
          if (rollbackFailed) {
            return res.status(500).json({
              success: false,
              rollback_failed: true,
              error: 'Session Credit Failed And Member Time Balance Rollback Could Not Be Confirmed. Please See The Front Desk.',
            });
          }
          throw addErr;
        }

        const transferPayload = {
          member_id,
          minutes_added: purchasedMinutes,
          previous_balance: currentBalance,
          new_balance: Math.max(0, currentBalance - purchasedMinutes),
          added_to_active_session: true,
          purchase_logged: true,
          replayed: false,
        };
        recentCreditTransfers.set(transferScopeKey, { at: Date.now(), payload: transferPayload });
        if (recentCreditTransfers.size > 500) {
          const oldest = recentCreditTransfers.keys().next().value;
          if (oldest) recentCreditTransfers.delete(oldest);
        }

        return res.status(200).json({
          success: true,
          data: transferPayload,
        });
      }

      // Mode 2: Paid Kiosk Purchase — requires positive payment amount AND verified Staff PIN approval
      const parsedAmount = Number(amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > MAX_PAYMENT_AMOUNT) {
        return res.status(400).json({
          success: false,
          error: 'Positive Payment Amount Is Required'
        });
      }

      // 2026-12-10 route audit (CMD-B). The minutes AND the price both came
      // from the request, so a staff PIN approved whatever pair was sent: 720
      // minutes for one dollar was a valid purchase. The price is now the
      // room's own rate for the minutes bought, worked out here exactly as the
      // kiosk works it out; a request that names any other amount is refused
      // before the PIN is even looked at, and the ledger records the room's
      // price. A rate that cannot be read refuses the sale.
      const { data: rateRow, error: rateErr } = await getSupabase()
        .from('commander_venue_settings')
        .select('time_billing_rate')
        .eq('venue_id', member.venue_id)
        .maybeSingle();
      if (rateErr) {
        console.error('[kiosk/buy-time] time billing rate lookup failed:', rateErr.message || rateErr);
        return res.status(503).json({ success: false, error: 'The Time Rate Could Not Be Read. Please See The Front Desk.' });
      }
      const roomRate = Number(rateRow?.time_billing_rate);
      const ratePerHour = Number.isFinite(roomRate) && roomRate > 0 ? roomRate : KIOSK_DEFAULT_RATE_PER_HOUR;
      const price = kioskTimePrice(purchasedMinutes, ratePerHour);
      if (Math.abs(parsedAmount - price) > 0.005) {
        return res.status(409).json({
          success: false,
          code: 'PRICE_MISMATCH',
          error: `${purchasedMinutes} Minutes Cost $${price.toFixed(2)} At This Room's Rate. Please Start The Purchase Again.`
        });
      }

      const cleanPin = typeof staff_pin === 'string' ? staff_pin.trim() : '';
      if (!/^\d{4,8}$/.test(cleanPin)) {
        return res.status(403).json({
          success: false,
          error: 'Cashier Or Staff PIN Approval Is Required For Kiosk Time Purchases'
        });
      }

      // 2026-12-08 (wave 2): wrong approval PINs draw on the kiosk session's
      // guess budget (src/lib/commander/pinGuessBudget.js). Before this the
      // only limit was an in-memory ten a minute per address.
      const pinGate = await openPinGate(getSupabase(), { staff: _staff, venueId: member.venue_id, tag: 'kiosk/buy-time' });
      if (pinGate.refusal) {
        if (pinGate.refusal.retryAfter) res.setHeader('Retry-After', pinGate.refusal.retryAfter);
        return res.status(pinGate.refusal.status).json({ success: false, error: pinGate.refusal.message, code: pinGate.refusal.code });
      }
      const pinFailed = async () => {
        const down = await pinGate.fail();
        if (down) {
          res.setHeader('Retry-After', down.retryAfter);
          return res.status(down.status).json({ success: false, error: down.message, code: down.code });
        }
        return res.status(403).json({ success: false, error: 'Invalid Staff Approval PIN' });
      };

      const { data: verifiedStaffId, error: pinRpcErr } = await getSupabase()
        .rpc('fn_verify_staff_pin', { p_venue_id: String(member.venue_id), p_pin: cleanPin });

      if (pinRpcErr) throw pinRpcErr;
      if (!verifiedStaffId) {
        return pinFailed();
      }

      const { data: approvingStaff, error: staffLookupErr } = await getSupabase()
        .from('commander_staff')
        .select('id, venue_id, is_active')
        .eq('id', verifiedStaffId)
        .eq('venue_id', member.venue_id)
        .eq('is_active', true)
        .maybeSingle();

      if (staffLookupErr) throw staffLookupErr;
      if (!approvingStaff) {
        return pinFailed();
      }

      const { data: result, error: purchaseError } = await getSupabase()
        .rpc('commander_txn_member_time_purchase', {
          p_member_id: member_id,
          p_minutes: purchasedMinutes,
          p_session_id: isSeated ? activeSession[0].id : null,
          p_venue_id: member.venue_id,
          p_amount_paid: price,
          p_payment_method: payment_method || 'kiosk',
          p_purchased_by: `kiosk_staff:${approvingStaff.id}`,
          p_idempotency_key: idempotencyKey
        });

      if (purchaseError) {
        console.error('[kiosk/buy-time] FAILED to apply time purchase - no minutes granted and no ledger row written:', {
          member_id,
          venue_id: member.venue_id,
          minutes_purchased: purchasedMinutes,
          error: purchaseError.message || purchaseError
        });
        if (purchaseError.code === 'P0002') {
          return res.status(404).json({ success: false, error: 'Member Not Found' });
        }
        throw purchaseError;
      }

      const newBalance = result?.new_balance ?? currentBalance;

      return res.status(200).json({
        success: true,
        data: {
          member_id,
          minutes_added: purchasedMinutes,
          amount_paid: price,
          previous_balance: result?.previous_balance ?? currentBalance,
          new_balance: newBalance,
          added_to_active_session: result?.added_to_active_session ?? isSeated,
          purchase_logged: true,
          replayed: result?.replayed === true
        }
      });
    } catch (err) {
      console.warn('Kiosk buy time error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed To Complete Time Purchase' });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
