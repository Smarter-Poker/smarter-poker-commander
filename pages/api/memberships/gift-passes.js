/**
 * Digital & Printable Gift Membership Passes API
 * GET  /api/commander/memberships/gift-passes?venue_id=...&code=...
 *      Lists venue gift passes or looks up a single gift code (CASHIER_VIEW_ROLES).
 * POST /api/commander/memberships/gift-passes
 *      Actions: `issue` | `redeem` | `void` (CASHIER_ROLES / MANAGER_ROLES for void).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { CASHIER_VIEW_ROLES, CASHIER_ROLES, MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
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
      let query = db
        .from('commander_membership_gift_passes')
        .select('id, venue_id, plan_id, plan_name, plan_tier, gift_code, amount_paid, payment_method, purchaser_member_id, purchaser_name, recipient_name, status, redeemed_by_member_id, redeemed_at, voided_at, expires_at, issued_by_name, created_at')
        .eq('venue_id', venueId);
      if (code) {
        if (!GIFT_CODE_RE.test(code)) {
          return res.status(400).json({ success: false, error: 'Invalid Gift Code Format' });
        }
        const { data, error } = await query.eq('gift_code', code).maybeSingle();
        if (error) throw error;
        return sendOk(res, { gift_pass: data || null });
      }
      const { data, error } = await query.order('created_at', { ascending: false }).limit(100);
      if (error) throw error;
      return sendOk(res, { gift_passes: data || [] });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';

    if (action === 'issue') {
      if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Issue Gift Membership')) return;
      if (await refuseIfDayClosed(db, res, venueId)) return;
      const planId = typeof body.plan_id === 'string' ? body.plan_id.trim() : '';
      if (!UUID_RE.test(planId)) {
        return res.status(400).json({ success: false, error: 'A Valid Membership Plan Is Required' });
      }
      // Derive authoritative plan price server-side from commander_membership_plans
      const { data: planRow, error: planErr } = await db
        .from('commander_membership_plans')
        .select('id, name, tier, price_daily, price_weekly, price_monthly, price_yearly, is_active')
        .eq('venue_id', venueId)
        .eq('id', planId)
        .maybeSingle();
      if (planErr) throw planErr;
      if (!planRow || planRow.is_active === false) {
        return res.status(404).json({ success: false, error: 'Active Membership Plan Not Found At This Venue' });
      }
      const billingCycle = String(body.billing_cycle || '').trim().toLowerCase();
      const cyclePriceMap = {
        daily: Number(planRow.price_daily),
        weekly: Number(planRow.price_weekly),
        monthly: Number(planRow.price_monthly),
        yearly: Number(planRow.price_yearly),
        annual: Number(planRow.price_yearly),
      };
      const configuredPrices = [
        planRow.price_monthly,
        planRow.price_yearly,
        planRow.price_weekly,
        planRow.price_daily,
      ]
        .map((n) => Number(n))
        .filter((n) => Number.isFinite(n) && n > 0);
      const authoritativeDefault =
        Number.isFinite(cyclePriceMap[billingCycle]) && cyclePriceMap[billingCycle] > 0
          ? cyclePriceMap[billingCycle]
          : configuredPrices[0];

      const clientPrice =
        body.amount_paid !== undefined || body.price !== undefined
          ? Number(body.amount_paid ?? body.price)
          : authoritativeDefault;
      const isManagerRole = MANAGER_ROLES.includes(String(staff.role || '').toLowerCase());
      let price = authoritativeDefault;
      if (Number.isFinite(clientPrice) && clientPrice >= 0 && clientPrice <= 1_000_000) {
        const matchesConfiguredTier = configuredPrices.some((p) => Math.abs(p - clientPrice) < 0.005);
        if (matchesConfiguredTier || isManagerRole || !Number.isFinite(authoritativeDefault)) {
          price = clientPrice;
        } else {
          return res.status(403).json({
            success: false,
            error: 'Custom Gift Membership Pricing Requires Manager Authority',
          });
        }
      }
      if (!Number.isFinite(price) || price < 0 || price > 1_000_000) {
        return res.status(400).json({ success: false, error: 'A Valid Plan Price Is Required' });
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

      const { data, error } = await db.rpc('commander_issue_membership_gift_pass', {
        p_venue: venueId,
        p_plan: planId,
        p_price: Math.round(price * 100) / 100,
        p_method: method,
        p_purchaser_member: purchaserMemberId,
        p_purchaser_name: String(body.purchaser_name || '').trim().slice(0, 120),
        p_recipient_name: String(body.recipient_name || '').trim().slice(0, 120),
        p_gift_code: giftCode,
        p_expires_days: expiresDays,
        p_actor: staff.id,
        p_actor_name: staff.display_name || staff.name || 'Staff',
        p_operation: operationId,
      });
      if (error) {
        return res.status(400).json({ success: false, error: error.message || 'Could Not Issue Gift Membership' });
      }
      recordStaffAction({
        staff,
        req,
        action: 'membership_gift_issued',
        category: 'cashier',
        targetType: 'gift_pass',
        targetId: data?.gift_pass?.id || giftCode,
        message: `Issued Gift Membership Pass ${giftCode}`,
        metadata: { gift_code: giftCode, plan_id: planId, amount_paid: price },
      }).catch(() => {});
      return sendOk(res, data);
    }

    if (action === 'redeem') {
      if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Redeem Gift Membership')) return;
      if (await refuseIfDayClosed(db, res, venueId)) return;
      const giftCode = typeof body.gift_code === 'string' ? body.gift_code.trim().toUpperCase() : '';
      const memberId = typeof body.member_id === 'string' ? body.member_id.trim() : '';
      if (!GIFT_CODE_RE.test(giftCode) || !UUID_RE.test(memberId)) {
        return res.status(400).json({ success: false, error: 'Valid Gift Code And Member ID Are Required' });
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
        p_actor: staff.id,
        p_actor_name: staff.display_name || staff.name || 'Staff',
        p_timezone: timezone,
        p_operation: operationId,
      });
      if (error) {
        return res.status(400).json({ success: false, error: error.message || 'Could Not Redeem Gift Membership' });
      }
      recordStaffAction({
        staff,
        req,
        action: 'membership_gift_redeemed',
        category: 'cashier',
        targetType: 'member',
        targetId: memberId,
        message: `Redeemed Gift Membership Pass ${giftCode}`,
        metadata: { gift_code: giftCode, expires_at: data?.expires_at || null },
      }).catch(() => {});
      return sendOk(res, data);
    }

    if (action === 'void') {
      if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Void Gift Membership')) return;
      if (await refuseIfDayClosed(db, res, venueId)) return;
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!UUID_RE.test(id)) {
        return res.status(400).json({ success: false, error: 'A Valid Gift Pass ID Is Required' });
      }
      const { data: existingPass, error: existingErr } = await db
        .from('commander_membership_gift_passes')
        .select('id, venue_id, gift_code, status, amount_paid, payment_method, created_at')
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
      const reason = typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 240)
        : 'Manager Voided Unredeemed Gift Membership';
      const { data: voidResult, error: voidErr } = await db.rpc('commander_void_membership_gift_pass', {
        p_venue: venueId,
        p_pass_id: id,
        p_actor: staff.id,
        p_actor_name: staff.display_name || staff.name || 'Manager',
        p_reason: reason,
      });
      if (voidErr) {
        return res.status(400).json({ success: false, error: voidErr.message || 'Could Not Void Gift Pass' });
      }
      recordStaffAction({
        staff,
        req,
        action: 'membership_gift_voided',
        category: 'cashier',
        targetType: 'gift_pass',
        targetId: id,
        message: `Voided Gift Membership Pass ${existingPass.gift_code}`,
        metadata: {
          gift_code: existingPass.gift_code,
          reason,
          reversal_tx_id: voidResult?.reversal_transaction_id || null,
        },
      }).catch(() => {});
      return sendOk(res, {
        gift_pass: voidResult?.gift_pass || { id, gift_code: existingPass.gift_code, status: 'voided' },
        reversal_transaction_id: voidResult?.reversal_transaction_id || null,
      });
    }

    return res.status(400).json({ success: false, error: 'Action Must Be Issue, Redeem, Or Void' });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[pages/api/memberships/gift-passes.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
