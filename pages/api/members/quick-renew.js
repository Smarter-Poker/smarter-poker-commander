/**
 * POST /api/commander/members/quick-renew
 *
 * Inline 1-Tap Returning Member Renewal from Add Member, Step 1 (2026-12-13).
 *
 *   action 'check'  - returns whether an ID re-scan is needed: only when the ID
 *                     on file (commander_members.id_expiry) has expired, or the
 *                     club's waiver version (commander_venue_settings
 *                     .desk_customization.id_security.waiver_version) differs
 *                     from the version the member signed
 *                     (commander_members.waiver_version).
 *   action 'renew'  - takes the payment with the employee PIN through the
 *                     Cashier's own money path, commander_purchase_membership
 *                     at the quoted price (same ledger rows, same idempotency
 *                     key cashier:<venue>:membership_<operation_id>, same audit
 *                     action, same referral and member events), after recording
 *                     a valid re-scan when one was needed.
 *
 * The Cashier's stops apply: self-exclusion and daily limits
 * (cashierInflowGuards.js) and the expired-ID stop (expiredIdStop.js). A sale
 * that is already recorded is answered from the ledger, never judged again.
 * `not_posted: true` means nothing was charged by this operation.
 *
 * Auth: STAFF session (cashier view roles) + a 4-6 digit Cashier, Dual-Rate,
 * Manager or Owner PIN verified server-side before any write.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, verifyPin, guardCageSecondFactor } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { hasRole, CASHIER_ROLES, CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { openPinGate, sendPinRefusal } from '../../../src/lib/commander/pinGuessBudget';
import { isEnterableStaffPin } from '../../../src/lib/commander/staffPinRules';
import { isCashTxPaymentMethod } from '../../../src/lib/commander/paymentMethods';
import { checkCashierMemberInflowEligibility } from '../../../src/lib/commander/cashier/cashierInflowGuards';
import { checkExpiredIdStop } from '../../../src/lib/commander/expiredIdStop';
import { afterMembershipSale } from '../../../src/lib/commander/membershipSale';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { logAction } from '../../../src/lib/commander/audit';
import { enforcedIdSecurity } from '../../../src/lib/commander/clubWaiver';
import { quickRenewCompliance, normalizeIdToken, roundMoney } from '../../../src/lib/commander/memberBundle';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MEMBER_SELECT = 'id, venue_id, first_name, last_name, member_number, membership_status, membership_tier, membership_expires, id_number, id_state, id_expiry, waiver_version, waiver_signed_at';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('members/quick-renew'));
  }
  return _supabase;
}

function fail(res, status, code, error, extra = {}) {
  return res.status(status).json({ success: false, code, error, ...extra });
}
const NOT_POSTED = { not_posted: true };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return undefined;
    if (req.method !== 'POST') return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');

    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    if (staff !== true && denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Renewing Memberships')) return undefined;
    if (!(await guardCageSecondFactor(req, res, staff))) return undefined;

    const body = req.body || {};
    const venueId = body.venue_id !== undefined && body.venue_id !== null && body.venue_id !== '' ? body.venue_id : staff?.venue_id;
    if (!venueId) return fail(res, 400, 'VENUE_REQUIRED', 'Venue ID Is Required');
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return undefined;
    const action = body.action === 'renew' ? 'renew' : body.action === 'check' ? 'check' : null;
    if (!action) return fail(res, 400, 'INVALID_ACTION', 'Invalid Renewal Action');
    const memberId = typeof body.member_id === 'string' ? body.member_id.trim() : '';
    if (!UUID_RE.test(memberId)) return fail(res, 400, 'INVALID_MEMBER', 'Invalid Member ID');

    const sb = getSupabase();
    const [{ data: member, error: memberErr }, { data: settings, error: settingsErr }] = await Promise.all([
      sb.from('commander_members').select(MEMBER_SELECT).eq('id', memberId).eq('venue_id', venueId).maybeSingle(),
      sb.from('commander_venue_settings').select('desk_customization, house_rules').eq('venue_id', Number(venueId)).maybeSingle(),
    ]);
    if (memberErr || settingsErr) {
      console.warn('[members/quick-renew] lookup failed:', memberErr?.code || settingsErr?.code || 'unknown');
      return fail(res, 503, 'LOOKUP_UNAVAILABLE', 'Could Not Load The Member Or Club Settings. Try Again.');
    }
    if (!member) return fail(res, 404, 'MEMBER_NOT_FOUND', 'Member Card Not Found At This Club');
    if (['suspended', 'banned', 'self_excluded'].includes(String(member.membership_status || '').toLowerCase())) {
      return fail(res, 403, 'MEMBER_RESTRICTED', 'This Member Card Is Restricted');
    }

    const idSecurity = enforcedIdSecurity(settings);
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, 0);
    const compliance = quickRenewCompliance({ member, idSecurity, todayKey });

    if (action === 'check') {
      return res.status(200).json({ success: true, data: { ...compliance, member_id: member.id } });
    }

    const planId = typeof body.plan_id === 'string' ? body.plan_id.trim() : '';
    const operationId = typeof body.operation_id === 'string' ? body.operation_id.trim() : '';
    const method = String(body.payment_method || '').trim().toLowerCase();
    const price = typeof body.price === 'number' ? body.price : Number(body.price);
    const collected = typeof body.amount_collected === 'number' ? body.amount_collected : Number(body.amount_collected);
    if (!UUID_RE.test(planId)) return fail(res, 400, 'INVALID_PLAN', 'Select A Membership Plan');
    if (!UUID_RE.test(operationId)) return fail(res, 400, 'INVALID_OPERATION', 'Valid Renewal Operation ID Is Required');
    if (!isCashTxPaymentMethod(method) || method === 'comp') return fail(res, 400, 'INVALID_METHOD', 'Please Select A Valid Payment Method');
    if (!Number.isFinite(price) || price < 0 || price > 1000000 || roundMoney(price) !== price) {
      return fail(res, 400, 'INVALID_PRICE', 'Invalid Membership Price');
    }
    if (!Number.isFinite(collected) || roundMoney(collected) < price || collected > 1000000) {
      return fail(res, 400, 'INVALID_TENDER', `Amount Collected Must Be At Least $${price.toFixed(2)}`);
    }
    const cleanPin = String(body.staff_pin || '').trim();
    if (!isEnterableStaffPin(cleanPin)) return fail(res, 400, 'INVALID_PIN', 'Enter A Valid 4 To 6 Digit Employee PIN To Confirm Payment');

    const saleKey = `cashier:${venueId}:membership_${operationId}`;
    const { data: priorSale, error: priorErr } = await sb.from('commander_cash_transactions')
      .select('id').eq('venue_id', venueId).eq('idempotency_key', saleKey).maybeSingle();
    if (priorErr) return fail(res, 503, 'OPERATION_CHECK_UNAVAILABLE', 'Could Not Verify Renewal Status. Try Again.');
    const isReplay = Boolean(priorSale?.id);
    // Nothing is on the ledger for this operation, so a refusal below says so.
    const refuse = (status, code, message) => fail(res, status, code, message, isReplay ? {} : NOT_POSTED);

    if (!isReplay) {
      const allowed = await checkCashierMemberInflowEligibility(sb, {
        venueId: Number(venueId), memberId: member.id, amount: price, excludeIdempotencyKeys: [saleKey],
      });
      if (!allowed.ok) return res.status(allowed.status).json({ ...allowed.body, ...NOT_POSTED });
    }

    // Re-scan only when needed, and validated before the PIN or any write.
    let compliancePatch = null;
    if (compliance.needs_rescan && !isReplay) {
      const scan = body.rescan && typeof body.rescan === 'object' ? body.rescan : {};
      const scanNumber = normalizeIdToken(scan.id_number);
      const scanExpiry = typeof scan.id_expiry === 'string' ? scan.id_expiry.trim().slice(0, 10) : '';
      if (scanNumber.length < 4 || !DATE_RE.test(scanExpiry)) {
        return refuse(409, 'RESCAN_REQUIRED', compliance.id_expired
          ? 'This Member\'s ID Has Expired. Scan Their Current ID To Renew.'
          : 'The Club Waiver Changed Since This Member Signed. Scan Their ID And Accept The Current Waiver To Renew.');
      }
      if (scanExpiry < todayKey) return refuse(409, 'SCANNED_ID_EXPIRED', 'The Scanned ID Is Expired. Renew At The Cashier With A Manager Override.');
      if (member.id_number && normalizeIdToken(member.id_number) !== scanNumber) {
        return refuse(409, 'SCANNED_ID_MISMATCH', 'The Scanned ID Does Not Match The ID On File. Update The ID On The Member Page First.');
      }
      compliancePatch = {
        id_number: String(scan.id_number).trim().slice(0, 64),
        id_expiry: scanExpiry,
        ...(typeof scan.id_state === 'string' && scan.id_state.trim() ? { id_state: scan.id_state.trim().slice(0, 16) } : {}),
      };
      if (compliance.waiver_outdated) {
        const signer = typeof body.waiver_signer_name === 'string' ? body.waiver_signer_name.trim().slice(0, 120) : '';
        if (body.waiver_accepted !== true || !signer) {
          return refuse(409, 'WAIVER_REQUIRED', `The Player Must Accept The Current Club Waiver (${compliance.waiver_version}) To Renew`);
        }
        Object.assign(compliancePatch, {
          waiver_signed_at: new Date().toISOString(),
          waiver_version: compliance.waiver_version,
          waiver_signer_name: signer,
        });
      }
    }

    const pinGate = await openPinGate(sb, { staff, venueId, tag: 'member-quick-renew-pin' });
    if (pinGate.refusal) return sendPinRefusal(res, pinGate.refusal);
    const pinStaff = await verifyPin(venueId, cleanPin);
    if (!pinStaff || pinStaff.is_active === false || String(pinStaff.venue_id) !== String(venueId)) {
      const down = await pinGate.fail();
      if (down) return sendPinRefusal(res, down);
      return refuse(401, 'INVALID_PIN', 'Invalid Employee PIN. Payment Was Not Confirmed.');
    }
    if (!hasRole(pinStaff, CASHIER_ROLES)) {
      const down = await pinGate.fail();
      if (down) return sendPinRefusal(res, down);
      return refuse(403, 'FORBIDDEN_PIN_ROLE', 'Only Cashier, Dual-Rate, Manager, Or Owner PINs Can Confirm Membership Payments.');
    }
    if (String(pinStaff.id) !== String(staff?.id || '')) {
      if (!(await guardCageSecondFactor(req, res, pinStaff))) return undefined;
    }
    const cashierName = pinStaff.display_name || pinStaff.name || 'Staff';

    if (compliancePatch) {
      const { data: patched, error: patchErr } = await sb.from('commander_members')
        .update({ ...compliancePatch, last_edited_at: new Date().toISOString(), last_edited_by: cashierName, last_edited_by_staff_id: pinStaff.id })
        .eq('id', member.id).eq('venue_id', venueId).select('id').maybeSingle();
      if (patchErr || !patched) {
        console.warn('[members/quick-renew] re-scan save failed:', patchErr?.code || 'no row');
        return refuse(503, 'RESCAN_SAVE_FAILED', 'Could Not Save The Re-Scanned ID. Nothing Was Charged.');
      }
    }

    // Judged on the saved record, after any re-scan above was stored. A manager
    // override is taken at the Cashier.
    const idStop = await checkExpiredIdStop(sb, {
      venueId: Number(venueId), memberId: member.id, type: 'membership', paymentMethods: [method], approvingStaff: pinStaff, recordedKey: saleKey,
    });
    if (!idStop.ok) return refuse(idStop.status, idStop.code, idStop.message);

    // The Cashier's membership sale: same RPC, same arguments, the quoted price.
    const { data, error } = await sb.rpc('commander_purchase_membership', {
      p_venue: Number(venueId), p_member: member.id, p_plan: planId, p_price: price, p_method: method,
      p_actor: pinStaff.id, p_actor_name: cashierName, p_operation: operationId,
      p_day: businessDateKey(new Date(), timeZone, rolloverHour), p_timezone: timeZone,
      p_apply_credit: true,
    });
    if (error) {
      if (error.code === '22023') return refuse(409, 'MEMBERSHIP_NOT_POSTED', error.message);
      if (error.code === '23505') return fail(res, 409, 'RECEIPT_KEY_CONFLICT', 'Membership Receipt Key Conflict. Review The Original Receipt.');
      console.error('[members/quick-renew] membership settlement failed', error.code);
      return fail(res, 500, 'UNCONFIRMED', 'Membership Payment Unconfirmed. Retry The Same Request.');
    }
    const transaction = data?.transaction || null;
    if (!transaction?.id) return fail(res, 500, 'UNCONFIRMED', 'Membership Payment Unconfirmed. Retry The Same Request.');
    const changeDue = method === 'cash' ? roundMoney(Math.max(0, collected - price)) : 0;
    await afterMembershipSale(sb, { ...transaction, venue_id: Number(venueId) }, { ...data, member_id: member.id });
    if (!data.replayed) {
      try {
        await logAction({ action: 'cashier_membership', category: 'cashier' }, {
          venueId: Number(venueId), staffId: pinStaff.id, targetId: transaction.id,
          targetType: 'commander_cash_transactions', targetName: transaction.player_name,
          metadata: { amount: transaction.amount, method: transaction.payment_method, memberId: member.id, source: 'quick_renew',
            ...(compliancePatch ? { rescanned: true, waiverResigned: Boolean(compliancePatch.waiver_version), ...(compliancePatch.waiver_version ? { waiverVersion: compliancePatch.waiver_version, waiverMethod: idSecurity.waiver_method } : {}) } : {}) },
          req,
        });
      } catch (auditErr) {
        console.warn('[members/quick-renew] audit log warning:', auditErr?.message || 'unknown');
      }
    }
    const { data: venue, error: venueErr } = await sb.from('poker_venues').select('name').eq('id', venueId).maybeSingle();
    if (venueErr) console.warn('[members/quick-renew] venue name lookup warning:', venueErr.code || 'unknown');
    return res.status(data.replayed ? 200 : 201).json({
      success: true,
      replayed: Boolean(data.replayed),
      data: {
        transaction,
        member_id: member.id,
        plan_name: data.plan_name || null,
        expires_at: data.expires_at || null,
        membership: data.membership || null,
        amount_due: price,
        upgrade_credit: Number(data.upgrade_credit) || 0,
        voided: Boolean(transaction.voided_at),
        amount_collected: data.replayed ? null : roundMoney(collected),
        change_due: data.replayed ? null : changeDue,
        payment_method: method,
        cashier_name: cashierName,
        venue_name: venue?.name || 'Club Commander',
        rescan_recorded: Boolean(compliancePatch),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[members/quick-renew] exception:', err?.message || err);
    if (!res.headersSent) return fail(res, 500, 'SERVER_ERROR', 'Failed To Renew Membership');
    return undefined;
  }
}
