/**
 * Membership Promo Codes API (2026-12-14)
 *
 * GET  /api/commander/memberships/promo-codes?venue_id        staff: codes with live redemption counts
 * POST /api/commander/memberships/promo-codes                  manager: create, or { id, is_active } to switch on/off
 *   create body: { venue_id, code, label, kind: percent|amount|price, value, plan_id?, first_purchase_only?,
 *                  max_redemptions?, per_member_limit?, starts_at?, ends_at? }
 * Codes are never deleted: a redemption keeps pointing at its code for the record.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { CASHIER_VIEW_ROLES, MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { logAction } from '../../../src/lib/commander/audit';
import { normalizePromoCode } from '../../../src/lib/commander/membershipLifecycle';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ['percent', 'amount', 'price'];

let _supabase = null;
function db() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('memberships/promo-codes'));
  }
  return _supabase;
}

function optionalDate(v) {
  if (v === undefined || v === null || v === '') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

function optionalPositiveInt(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 1000000 ? n : undefined;
}

/** Validate a create body into a row, or return { error }. */
export function buildPromoRow(body, venueId) {
  const code = normalizePromoCode(body.code);
  if (!code) return { error: 'Promo Codes Are 3 To 24 Letters, Numbers Or Dashes' };
  const kind = String(body.kind || '');
  if (!KINDS.includes(kind)) return { error: 'Choose Percent Off, Amount Off Or Fixed Price' };
  const value = Math.round(Number(body.value) * 100) / 100;
  if (!Number.isFinite(value) || value < 0 || value > 1000000) return { error: 'Enter A Valid Discount' };
  if (kind === 'percent' && (value <= 0 || value > 100)) return { error: 'Percent Off Must Be 1 To 100' };
  if (kind === 'amount' && value <= 0) return { error: 'Amount Off Must Be More Than 0' };
  const startsAt = optionalDate(body.starts_at);
  const endsAt = optionalDate(body.ends_at);
  if (startsAt === undefined || endsAt === undefined) return { error: 'Enter Valid Start And End Dates' };
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) return { error: 'End Date Must Be After Start Date' };
  const maxRedemptions = optionalPositiveInt(body.max_redemptions);
  const perMember = optionalPositiveInt(body.per_member_limit);
  if (maxRedemptions === undefined || perMember === undefined) return { error: 'Use Whole Numbers For Limits' };
  const planId = body.plan_id ? String(body.plan_id) : null;
  if (planId && !UUID.test(planId)) return { error: 'Choose A Valid Plan' };
  return {
    row: {
      venue_id: Number(venueId), code, label: String(body.label || '').trim().slice(0, 80), kind, value,
      plan_id: planId, first_purchase_only: body.first_purchase_only === true,
      max_redemptions: maxRedemptions, per_member_limit: perMember || 1,
      starts_at: startsAt, ends_at: endsAt, is_active: true,
    },
  };
}

// Auth: STAFF to read, MANAGER to write (guardStaff + role + denyCrossVenue)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
  try {
    const staff = await guardStaff(req, res);
    if (!staff) return;
    const venueId = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id;
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Promo Code')) return;

    if (req.method === 'GET') {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Membership Promo Codes')) return;
      const [codesRes, redRes] = await Promise.all([
        db().from('commander_membership_promo_codes').select('*').eq('venue_id', venueId)
          .order('created_at', { ascending: false }).limit(200),
        readAllPages(() => db().from('commander_membership_promo_redemptions').select('promo_code_id, discount')
          .eq('venue_id', venueId).is('voided_at', null).order('created_at', { ascending: true }), { maxRows: 100000 })
          .then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error })),
      ]);
      if (codesRes.error) throw codesRes.error;
      if (redRes.error) throw redRes.error;
      const counts = {};
      for (const r of redRes.data || []) {
        const c = counts[r.promo_code_id] || (counts[r.promo_code_id] = { redemptions: 0, discount_total: 0 });
        c.redemptions += 1;
        c.discount_total = Math.round((c.discount_total + Number(r.discount || 0)) * 100) / 100;
      }
      return sendOk(res, (codesRes.data || []).map((c) => ({ ...c, ...(counts[c.id] || { redemptions: 0, discount_total: 0 }) })));
    }

    if (!MANAGER_ROLES.includes(String(staff.role || '').toLowerCase())) {
      return res.status(403).json({ success: false, error: 'Manager Role Required' });
    }
    const body = req.body || {};
    if (body.id) {
      if (!UUID.test(String(body.id)) || typeof body.is_active !== 'boolean') {
        return res.status(400).json({ success: false, error: 'Invalid Promo Code Update' });
      }
      const { data, error } = await db().from('commander_membership_promo_codes')
        .update({ is_active: body.is_active, updated_at: new Date().toISOString() })
        .eq('id', body.id).eq('venue_id', venueId).select().maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ success: false, error: 'Promo Code Not Found' });
      await logAction({ action: 'membership_promo_toggle', category: 'settings' }, {
        venueId, staffId: staff.id, targetType: 'commander_membership_promo_codes', targetId: data.id,
        targetName: data.code, metadata: { is_active: body.is_active }, req,
      });
      return sendOk(res, data);
    }
    const built = buildPromoRow(body, venueId);
    if (built.error) return res.status(400).json({ success: false, error: built.error });
    if (built.row.plan_id) {
      const { data: plan, error } = await db().from('commander_membership_plans').select('id')
        .eq('id', built.row.plan_id).eq('venue_id', venueId).maybeSingle();
      if (error) throw error;
      if (!plan) return res.status(400).json({ success: false, error: 'Choose A Valid Plan' });
    }
    const { data, error } = await db().from('commander_membership_promo_codes')
      .insert({ ...built.row, created_by: staff.id || null }).select().maybeSingle();
    if (error) {
      if (error.code === '23505') return res.status(409).json({ success: false, error: 'That Code Already Exists At This Club' });
      throw error;
    }
    await logAction({ action: 'membership_promo_create', category: 'settings' }, {
      venueId, staffId: staff.id, targetType: 'commander_membership_promo_codes', targetId: data.id, targetName: data.code,
      metadata: { kind: data.kind, value: data.value }, req,
    });
    return res.status(201).json({ success: true, data: { ...data, redemptions: 0, discount_total: 0 } });
  } catch (error) {
    reportApiError(error, req);
    return res.status(500).json({ success: false, error: 'Promo Codes Unavailable' });
  }
}

// Success responses go through one place, kept apart from the refusals above.
function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
