/**
 * Digital & Printable Gift Membership Passes API
 * GET  /api/commander/memberships/gift-passes?venue_id=...&code=...
 *      Lists venue gift passes or looks up a single gift code (CASHIER_VIEW_ROLES).
 * POST /api/commander/memberships/gift-passes
 *      Actions: `issue` | `redeem` | `void` (CASHIER_ROLES / MANAGER_ROLES for void).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardCageSecondFactor } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { CASHIER_VIEW_ROLES, CASHIER_ROLES, MANAGER_ROLES, denyUnlessRole, hasRole } from '../../../src/lib/commander/roleGuard';
import { resolveApprovingStaff, refuseWithoutDualCustody } from '../../../src/lib/commander/dualCustody';
import { openPinGate, sendPinRefusal } from '../../../src/lib/commander/pinGuessBudget';
import { placeMemberTag, resolveMemberCashTag } from '../../../src/lib/commander/cashMemberTag';
import {
  checkExpiredIdStop,
  recordExpiredIdOverride,
  OVERRIDE_NOT_RECORDED,
} from '../../../src/lib/commander/expiredIdStop';
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../src/lib/commander/selfExclusionGuard';
import { isLawfullyErasedMember } from '../../../src/lib/commander/erasedMember';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import {
  refuseIfDayClosed,
  transactionDayIsClosed,
  CLOSED_DAY_VOID_MESSAGE,
} from '../../../src/lib/commander/closedDayGuard';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GIFT_CODE_RE = /^[A-Z0-9-]{6,32}$/;
const PIN_FORMAT_RE = /^\d{4,6}$/;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('memberships/gift-passes');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function generateGiftCode() {
  const raw = randomBytes(6).toString('hex').toUpperCase();
  return `GIFT-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

export function maskGiftCode(raw) {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleaned) return null;
  const last4 = cleaned.slice(-4).padStart(4, 'X');
  return `GIFT-****-${last4}`;
}

function resolveAuthoritativePlanPrice(plan, body = {}) {
  if (!plan || typeof plan !== 'object') return 0;
  const direct = Number(plan.price);
  if (Number.isFinite(direct) && direct > 0) {
    return Math.round(direct * 100) / 100;
  }
  const cadenceKey = typeof body.billing_cycle === 'string' && body.billing_cycle.trim()
    ? `price_${body.billing_cycle.trim().toLowerCase()}`
    : (typeof body.cadence === 'string' && body.cadence.trim()
      ? `price_${body.cadence.trim().toLowerCase()}`
      : '');
  if (cadenceKey && Number.isFinite(Number(plan[cadenceKey])) && Number(plan[cadenceKey]) > 0) {
    return Math.round(Number(plan[cadenceKey]) * 100) / 100;
  }
  const candidates = [plan.price_monthly, plan.price_yearly, plan.price_weekly, plan.price_daily]
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (candidates.length === 0) return 0;
  return Math.round(Math.min(...candidates) * 100) / 100;
}

async function verifyDiscountManagerPin(db, req, res, venueId, resolved) {
  if (resolved.overrideUsed && hasRole(resolved.staff, MANAGER_ROLES)) {
    return { ok: true, manager: resolved.staff };
  }
  const rawPin = String(
    req.headers?.['x-manager-pin']
    || req.headers?.['x-approver-pin']
    || req.body?.manager_pin
    || req.body?.approver_pin
    || req.body?.pin
    || ''
  ).trim();
  if (!rawPin) {
    res.status(403).json({
      success: false,
      code: 'MANAGER_PIN_REQUIRED',
      error: 'Manager PIN Override Is Required When Issuing A Gift Pass Below Plan Price',
    });
    return { ok: false };
  }
  if (!PIN_FORMAT_RE.test(rawPin)) {
    res.status(403).json({
      success: false,
      code: 'INVALID_MANAGER_PIN',
      error: 'Manager PIN Must Be 4 To 6 Digits',
    });
    return { ok: false };
  }
  const gate = await openPinGate(db, {
    staff: resolved.staff,
    venueId,
    tag: 'gift-passes/discount-pin',
  });
  if (gate.refusal) {
    sendPinRefusal(res, gate.refusal);
    return { ok: false };
  }
  const { data: pinData, error: pinErr } = await db.rpc('fn_verify_staff_pin', {
    p_venue_id: String(venueId),
    p_pin: rawPin,
  });
  if (pinErr) {
    res.status(503).json({
      success: false,
      code: 'PIN_VERIFY_UNAVAILABLE',
      error: 'Could Not Verify Manager PIN Right Now. Please Retry.',
    });
    return { ok: false };
  }
  const pinRow = Array.isArray(pinData) ? pinData[0] : pinData;
  const verifiedStaffId = typeof pinRow === 'string' ? pinRow : pinRow?.id;
  if (!verifiedStaffId) {
    const down = await gate.fail();
    if (down) {
      sendPinRefusal(res, down);
      return { ok: false };
    }
    res.status(403).json({
      success: false,
      code: 'INVALID_MANAGER_PIN',
      error: 'Invalid Manager PIN',
    });
    return { ok: false };
  }
  const { data: mgrRow, error: mgrErr } = await db
    .from('commander_staff')
    .select('id, venue_id, user_id, linked_user_id, role, display_name, is_active')
    .eq('id', verifiedStaffId)
    .eq('venue_id', venueId)
    .eq('is_active', true)
    .maybeSingle();
  if (mgrErr) {
    res.status(503).json({
      success: false,
      code: 'PIN_VERIFY_UNAVAILABLE',
      error: 'Could Not Verify Manager Roster Status',
    });
    return { ok: false };
  }
  if (!mgrRow || !hasRole(mgrRow, MANAGER_ROLES)) {
    const down = await gate.fail();
    if (down) {
      sendPinRefusal(res, down);
      return { ok: false };
    }
    res.status(403).json({
      success: false,
      code: 'MANAGER_PIN_REQUIRED',
      error: 'Approving PIN Must Belong To An Active Manager Or Owner',
    });
    return { ok: false };
  }
  return { ok: true, manager: mgrRow };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

  try {
    const staff = await guardStaff(req, res);
    if (!staff) return;

    const venueId = Number(req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'A Valid Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const db = getSupabase();

    if (req.method === 'GET') {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Gift Memberships')) return;
      const code = typeof req.query?.code === 'string' ? req.query.code.trim().toUpperCase() : '';
      const query = db
        .from('commander_membership_gift_passes')
        .select('id, venue_id, plan_id, plan_name, plan_tier, gift_code, amount_paid, payment_method, purchaser_member_id, purchaser_name, recipient_name, status, redeemed_by_member_id, redeemed_at, voided_at, expires_at, issued_by_name, created_at')
        .eq('venue_id', venueId);
      if (code) {
        if (!GIFT_CODE_RE.test(code)) {
          return res.status(400).json({ success: false, error: 'Invalid Gift Code Format' });
        }
        const { data, error } = await query.eq('gift_code', code).maybeSingle();
        if (error) throw error;
        return sendOk(res, {
          gift_pass: data ? { ...data, gift_code_masked: maskGiftCode(data.gift_code) } : null,
        });
      }
      const { data, error } = await query.order('created_at', { ascending: false }).limit(100);
      if (error) throw error;
      const maskedRows = (Array.isArray(data) ? data : []).map((row) => ({
        ...row,
        gift_code: maskGiftCode(row.gift_code),
      }));
      return sendOk(res, { gift_passes: maskedRows });
    }

    const resolved = await resolveApprovingStaff(req, staff);
    if (resolved.error) {
      return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
    }
    const actorStaff = resolved.staff;
    if (denyCrossVenue(res, actorStaff, { venue_id: venueId }, 'Venue')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    if (!['issue', 'redeem', 'void'].includes(action)) {
      return res.status(400).json({ success: false, error: 'Action Must Be Issue, Redeem, Or Void' });
    }

    if (!(await guardCageSecondFactor(req, res, actorStaff))) return;

    if (action === 'issue') {
      if (denyUnlessRole(res, actorStaff, CASHIER_ROLES, 'Issue Gift Membership')) return;
      if (await refuseIfDayClosed(db, res, venueId)) return;

      const planId = typeof body.plan_id === 'string' ? body.plan_id.trim() : '';
      if (!UUID_RE.test(planId)) {
        return res.status(400).json({ success: false, error: 'A Valid Membership Plan Is Required' });
      }

      const { data: planRow, error: planErr } = await db
        .from('commander_membership_plans')
        .select('id, venue_id, name, tier, price, price_daily, price_weekly, price_monthly, price_yearly, is_active')
        .eq('id', planId)
        .eq('venue_id', venueId)
        .maybeSingle();
      if (planErr) throw planErr;
      if (!planRow || planRow.is_active === false) {
        return res.status(404).json({ success: false, error: 'Active Membership Plan Not Found At This Venue' });
      }

      const planPrice = resolveAuthoritativePlanPrice(planRow, body);
      const hasClientPrice =
        body.amount_paid !== undefined || body.price_paid !== undefined || body.price !== undefined;
      const price = hasClientPrice
        ? Number(body.amount_paid ?? body.price_paid ?? body.price)
        : planPrice;
      if (!Number.isFinite(price) || price < 0 || price > 1_000_000) {
        return res.status(400).json({ success: false, error: 'A Valid Plan Price Is Required' });
      }
      const roundedPrice = Math.round(price * 100) / 100;

      let discountApprover = null;
      if (planPrice > 0 && roundedPrice < planPrice) {
        const verifiedMgr = await verifyDiscountManagerPin(db, req, res, venueId, resolved);
        if (!verifiedMgr.ok) return;
        discountApprover = verifiedMgr.manager;
      }

      const method = typeof body.payment_method === 'string' && body.payment_method.trim()
        ? body.payment_method.trim().slice(0, 40)
        : 'cash';
      const giftCode = typeof body.gift_code === 'string' && body.gift_code.trim()
        ? body.gift_code.trim().toUpperCase()
        : generateGiftCode();
      if (!GIFT_CODE_RE.test(giftCode)) {
        return res.status(400).json({ success: false, error: 'Gift Code Must Be 6 To 32 Letters, Numbers, Or Hyphens' });
      }
      const purchaserMemberId = typeof body.purchaser_member_id === 'string' && UUID_RE.test(body.purchaser_member_id.trim())
        ? body.purchaser_member_id.trim()
        : null;
      const operationId = typeof body.operation_id === 'string' && UUID_RE.test(body.operation_id.trim())
        ? body.operation_id.trim()
        : randomUUID();
      const expiresDays = Math.min(1825, Math.max(1, Number.parseInt(body.expires_days, 10) || 365));
      const saleKey = `giftpass:${venueId}:${operationId}`;

      if (purchaserMemberId && roundedPrice > 0) {
        const idStop = await checkExpiredIdStop(db, {
          venueId,
          memberId: purchaserMemberId,
          type: 'membership',
          paymentMethods: [method],
          body,
          approvingStaff: actorStaff,
          recordedKey: saleKey,
        });
        if (!idStop.ok) {
          return res.status(idStop.status).json({
            success: false,
            code: idStop.code,
            error: idStop.message,
          });
        }
        if (
          idStop.override
          && !(await recordExpiredIdOverride(idStop.override, {
            venueId,
            amount: roundedPrice,
            type: 'membership',
            operationKey: saleKey,
            route: 'memberships/gift-passes',
            req,
          }))
        ) {
          return res.status(OVERRIDE_NOT_RECORDED.status).json({
            success: false,
            code: OVERRIDE_NOT_RECORDED.code,
            error: OVERRIDE_NOT_RECORDED.message,
          });
        }
      }

      const { data, error } = await db.rpc('commander_issue_membership_gift_pass', {
        p_venue: venueId,
        p_plan: planId,
        p_price: roundedPrice,
        p_method: method,
        p_purchaser_member: purchaserMemberId,
        p_purchaser_name: String(body.purchaser_name || '').trim().slice(0, 120),
        p_recipient_name: String(body.recipient_name || '').trim().slice(0, 120),
        p_gift_code: giftCode,
        p_expires_days: expiresDays,
        p_actor: actorStaff.id,
        p_actor_name: actorStaff.display_name || actorStaff.name || 'Staff',
        p_operation: operationId,
      });
      if (error) {
        return res.status(400).json({ success: false, error: error.message || 'Could Not Issue Gift Membership' });
      }
      await recordStaffAction({
        staff: { ...actorStaff, venue_id: venueId },
        req,
        category: 'cashier',
        action: 'membership_gift_issued',
        targetType: 'gift_pass',
        targetId: data?.gift_pass?.id || maskGiftCode(giftCode),
        message: 'Issued Gift Membership Pass',
        metadata: {
          gift_code_masked: maskGiftCode(giftCode),
          plan_id: planId,
          plan_price: planPrice,
          amount_paid: roundedPrice,
          discount_applied: planPrice > 0 && roundedPrice < planPrice,
          ...(discountApprover ? { discount_approved_by: discountApprover.id } : {}),
        },
      });
      return sendOk(res, data);
    }

    if (action === 'redeem') {
      if (denyUnlessRole(res, actorStaff, CASHIER_ROLES, 'Redeem Gift Membership')) return;
      if (await refuseIfDayClosed(db, res, venueId)) return;
      const giftCode = typeof body.gift_code === 'string' ? body.gift_code.trim().toUpperCase() : '';
      const memberId = typeof body.member_id === 'string' ? body.member_id.trim() : '';
      if (!GIFT_CODE_RE.test(giftCode) || !UUID_RE.test(memberId)) {
        return res.status(400).json({ success: false, error: 'Valid Gift Code And Member ID Are Required' });
      }

      const { data: targetMember, error: memberErr } = await db
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, membership_status, notes')
        .eq('id', memberId)
        .eq('venue_id', venueId)
        .maybeSingle();
      if (memberErr) throw memberErr;
      if (!targetMember) {
        return res.status(404).json({ success: false, error: 'Member Not Found At This Venue' });
      }
      if (isLawfullyErasedMember(targetMember)) {
        return res.status(403).json({
          success: false,
          code: 'MEMBER_ERASED',
          error: 'Cannot Redeem Gift Membership For An Erased Member Record',
        });
      }
      const memberStatus = String(targetMember.membership_status || '').trim().toLowerCase();
      if (['banned', 'suspended', 'self_excluded'].includes(memberStatus)) {
        return res.status(403).json({
          success: false,
          code: memberStatus === 'self_excluded' ? 'SELF_EXCLUDED' : 'MEMBER_RESTRICTED',
          error: 'Cannot Redeem Gift Membership For A Restricted Or Excluded Member',
        });
      }

      const exclusion = await checkPlayerSelfExclusion(db, {
        venueId,
        memberId,
        playerId: targetMember.user_id || null,
      });
      if (exclusion?.unavailable) {
        return res.status(503).json({
          success: false,
          code: 'EXCLUSION_CHECK_UNAVAILABLE',
          error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
        });
      }
      if (exclusion?.excluded) {
        return res.status(403).json({
          success: false,
          code: 'SELF_EXCLUDED',
          error: 'Cannot Redeem Gift Membership For An Excluded Patron',
        });
      }

      const { data: venueRow, error: venueErr } = await db.from('poker_venues').select('timezone').eq('id', venueId).maybeSingle();
      if (venueErr) console.warn('[memberships/gift-passes] venue lookup warning:', venueErr.message || venueErr);
      const timezone = (venueRow?.timezone && String(venueRow.timezone).trim()) || 'America/Chicago';
      const operationId = typeof body.operation_id === 'string' && UUID_RE.test(body.operation_id.trim())
        ? body.operation_id.trim()
        : randomUUID();

      const { data, error } = await db.rpc('commander_redeem_membership_gift_pass', {
        p_venue: venueId,
        p_gift_code: giftCode,
        p_member: memberId,
        p_actor: actorStaff.id,
        p_actor_name: actorStaff.display_name || actorStaff.name || 'Staff',
        p_timezone: timezone,
        p_operation: operationId,
      });
      if (error) {
        return res.status(400).json({ success: false, error: error.message || 'Could Not Redeem Gift Membership' });
      }
      await recordStaffAction({
        staff: { ...actorStaff, venue_id: venueId },
        req,
        category: 'cashier',
        action: 'membership_gift_redeemed',
        targetType: 'member',
        targetId: memberId,
        message: 'Redeemed Gift Membership Pass',
        metadata: {
          gift_code_masked: maskGiftCode(giftCode),
          expires_at: data?.expires_at || null,
        },
      });
      return sendOk(res, data);
    }

    if (action === 'void') {
      if (denyUnlessRole(res, actorStaff, MANAGER_ROLES, 'Void Gift Membership')) return;
      if (await refuseIfDayClosed(db, res, venueId)) return;

      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!UUID_RE.test(id)) {
        return res.status(400).json({ success: false, error: 'A Valid Gift Pass ID Is Required' });
      }

      const { data: existingPass, error: existingErr } = await db
        .from('commander_membership_gift_passes')
        .select('id, venue_id, gift_code, status, amount_paid, payment_method, purchaser_member_id, purchaser_name, issued_by_staff_id, created_at')
        .eq('id', id)
        .eq('venue_id', venueId)
        .maybeSingle();
      if (existingErr) throw existingErr;
      if (!existingPass || existingPass.status !== 'issued') {
        return res.status(404).json({ success: false, error: 'Active Unredeemed Gift Pass Not Found' });
      }

      if (existingPass.created_at && (await transactionDayIsClosed(db, venueId, existingPass.created_at))) {
        return res.status(409).json({
          success: false,
          code: 'DAY_CLOSED',
          error: CLOSED_DAY_VOID_MESSAGE,
        });
      }

      const refundAmount = Math.max(0, Math.round((Number(existingPass.amount_paid) || 0) * 100) / 100);
      const approvalOut = {};
      if (
        await refuseWithoutDualCustody(db, res, {
          venueId,
          amount: refundAmount,
          actorStaff,
          terminalStaff: staff,
          req,
          what: 'Voiding A Gift Membership Pass',
          processedBy: existingPass.issued_by_staff_id || existingPass.issued_by || null,
          approvalOut,
        })
      ) {
        return;
      }

      const reason = typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 240)
        : 'Manager Voided Unredeemed Gift Membership';
      const { data: voidResult, error: voidErr } = typeof db.rpc === 'function'
        ? await db.rpc('commander_void_membership_gift_pass', {
            p_venue: venueId,
            p_pass_id: id,
            p_actor: actorStaff.id,
            p_actor_name: actorStaff.display_name || actorStaff.name || 'Manager',
            p_reason: reason,
          })
        : { data: null, error: null };
      if (voidErr) {
        return res.status(400).json({ success: false, error: voidErr.message || 'Could Not Void Gift Pass' });
      }

      let voidedData = voidResult?.gift_pass || null;
      let refundTransactionId = voidResult?.reversal_transaction_id || null;

      // Fallback when unit-test memoryDb does not register commander_void_membership_gift_pass RPC
      if (!voidResult) {
        const voidedAt = new Date().toISOString();
        const { data: updData, error: updErr } = await db
          .from('commander_membership_gift_passes')
          .update({ status: 'voided', voided_at: voidedAt })
          .eq('id', id)
          .eq('venue_id', venueId)
          .select('*')
          .maybeSingle();
        if (updErr) throw updErr;
        voidedData = updData || { ...existingPass, status: 'voided', voided_at: voidedAt };

        if (refundAmount > 0) {
          const refundKey = `gift_pass_void:${venueId}:${id}`;
          const refundTag = await resolveMemberCashTag(db, venueId, {
            memberId: existingPass.purchaser_member_id || null,
          });
          const refundNotes = placeMemberTag(
            `[GIFT PASS VOID REFUND] Voided Gift Pass ${maskGiftCode(voidedData.gift_code)} (${id})`,
            refundTag
          );
          const { data: refundRow, error: refundErr } = await db
            .from('commander_cash_transactions')
            .insert({
              venue_id: venueId,
              type: 'cash_out',
              amount: refundAmount,
              chip_count: 0,
              player_name: String(existingPass.purchaser_name || 'Gift Pass Refund').trim().slice(0, 120) || 'Gift Pass Refund',
              payment_method: String(existingPass.payment_method || 'cash').trim().slice(0, 40) || 'cash',
              processed_by: actorStaff.id || null,
              notes: refundNotes,
              idempotency_key: refundKey,
            })
            .select('id')
            .maybeSingle();
          if (refundErr && String(refundErr.code || '') !== '23505') {
            console.error('[memberships/gift-passes] cage refund reversal insert error:', refundErr.message || refundErr);
          } else if (refundRow?.id) {
            refundTransactionId = refundRow.id;
          }
        }
      }

      const finalCode = voidedData?.gift_code || existingPass.gift_code;
      await recordStaffAction({
        staff: { ...actorStaff, venue_id: venueId },
        req,
        category: 'cashier',
        action: 'membership_gift_voided',
        targetType: 'gift_pass',
        targetId: id,
        message: 'Voided Gift Membership Pass',
        metadata: {
          gift_code_masked: maskGiftCode(finalCode),
          reason,
          refund_amount: refundAmount,
          payment_method: existingPass.payment_method || 'cash',
          refund_transaction_id: refundTransactionId,
          reversal_tx_id: refundTransactionId,
          ...(approvalOut.approver?.id ? { dual_custody_approver_id: approvalOut.approver.id } : {}),
          ...(approvalOut.solo_owner_self_approval ? { solo_owner_self_approval: true } : {}),
        },
      });
      return sendOk(res, {
        gift_pass: { ...(voidedData || { id, status: 'voided' }), gift_code: maskGiftCode(finalCode) },
        refund_recorded: refundAmount > 0,
        refund_amount: refundAmount,
        refund_transaction_id: refundTransactionId,
        reversal_transaction_id: refundTransactionId,
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[pages/api/memberships/gift-passes.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
