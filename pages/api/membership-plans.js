/**
 * Commander Membership Plans API
 * GET    - List plans for venue (staff auth) with active subscriber counts per tier
 * POST   - Create new plan (manager/owner auth)
 * PUT    - Update plan (manager/owner auth, explicit allowlist — zero mass-assignment)
 * DELETE - Deactivate plan (manager/owner auth)
 */
import { createRequestId, replayCreate } from '../../src/lib/commander/createRequest';
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { hasRole, MANAGER_ROLES } from '../../src/lib/commander/roleGuard';
import { fieldsError } from '../../src/lib/commander/inputBounds';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { normalizeSdColor } from '../../src/lib/commander/sdPalette';
import {
  isEarnedRewardPlan,
  buildDefaultMembershipPlans,
  PRICE_CHANGE_POLICIES,
} from '../../src/lib/commander/venueRewards';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../src/lib/commander/pagedRead';
import { recordStaffAction } from '../../src/lib/commander/staffAudit';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('membership-plans');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const PLAN_UPDATE_ALLOWLIST = [
  'name',
  'description',
  'color',
  'sort_order',
  'price_daily',
  'price_weekly',
  'price_monthly',
  'price_yearly',
  'seat_fee_override',
  'seat_fee_discount_pct',
  'comp_multiplier',
  'priority_waitlist',
  'free_food_drinks',
  'free_parking',
  'guest_passes_per_month',
  'reserved_seating',
  'tournament_discount_pct',
  'duo_discount_pct',
  'custom_perks',
  'max_members',
  'is_active',
  'price_change_policy',
];

const NULLABLE_PRICE_FIELDS = new Set([
  'price_daily',
  'price_weekly',
  'price_monthly',
  'price_yearly',
  'seat_fee_override',
]);

// 2026-12-10 (security leftovers): plan text and prices had no upper bound.
const MAX_PLAN_PRICE = 1000000;
export const PLAN_FIELD_RULES = Object.freeze({
  tier: { type: 'text', max: 40 },
  name: { type: 'text', max: 80 },
  description: { type: 'text', max: 500 },
  price_daily: { type: 'number', min: 0, max: MAX_PLAN_PRICE },
  price_weekly: { type: 'number', min: 0, max: MAX_PLAN_PRICE },
  price_monthly: { type: 'number', min: 0, max: MAX_PLAN_PRICE },
  price_yearly: { type: 'number', min: 0, max: MAX_PLAN_PRICE },
  seat_fee_override: { type: 'number', min: 0, max: MAX_PLAN_PRICE },
  guest_passes_per_month: { type: 'number', min: 0, max: 1000 },
  max_members: { type: 'number', min: 1, max: 1000000 },
  sort_order: { type: 'number', min: 0, max: 10000 },
});
const MAX_PERK_LENGTH = 120;

const PCT_FIELDS = new Set(['seat_fee_discount_pct', 'tournament_discount_pct', 'duo_discount_pct']);
const BOOL_FIELDS = new Set([
  'priority_waitlist',
  'free_food_drinks',
  'free_parking',
  'reserved_seating',
  'is_active',
]);

function parseNullableNumber(val, { min = 0, max = null, integer = false } = {}) {
  if (val === undefined) return { ok: true, value: undefined };
  if (val === null || String(val).trim() === '') return { ok: true, value: null };
  const n = Number(val);
  if (!Number.isFinite(n)) return { ok: false };
  if (min !== null && n < min) return { ok: false };
  if (max !== null && n > max) return { ok: false };
  return { ok: true, value: integer ? Math.round(n) : Math.round(n * 100) / 100 };
}

function sanitizeCustomPerks(val) {
  if (!Array.isArray(val)) return [];
  return val.map((p) => String(p || '').trim().slice(0, MAX_PERK_LENGTH)).filter(Boolean).slice(0, 20);
}

async function fetchVenuePlanSettings(venueId) {
  const defaults = { paid_memberships_enabled: true, publish_membership_plans: false };
  try {
    const { data, error } = await getSupabase()
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error || !data || Array.isArray(data)) return defaults;
    const tc = data?.desk_customization?.tc_config;
    if (!tc || typeof tc !== 'object') return defaults;
    return {
      paid_memberships_enabled: tc.paid_memberships_enabled !== false,
      publish_membership_plans: tc.publish_membership_plans === true,
    };
  } catch {
    return defaults;
  }
}

async function fetchActiveMemberCounts(venueId) {
  const counts = {};
  try {
    const { rows } = await readAllPages(
      () => getSupabase()
        .from('commander_members')
        .select('id, membership_tier')
        .eq('venue_id', venueId)
        .eq('membership_status', 'active'),
      { maxRows: 100000 }
    );
    if (Array.isArray(rows)) {
      for (const r of rows) {
        const tier = String(r.membership_tier || '').toLowerCase();
        if (!tier) continue;
        counts[tier] = (counts[tier] || 0) + 1;
      }
    }
  } catch (err) {
    console.error('[membership-plans] Active member counts error:', err?.message || err);
  }
  return counts;
}

export default async function handler(req, res) {
  try {
    const isWrite = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
    if (isWrite) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const { venue_id, id, include_inactive } = req.query;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }

    // GET requires staff auth + venue scope; writes require manager or owner role + venue scope
    const _authResult = isWrite
      ? await guardManager(req, res, venue_id)
      : await guardStaff(req, res);
    if (!_authResult) return;

    if (!isWrite && denyCrossVenue(res, _authResult, { venue_id }, 'Venue')) {
      return;
    }

    res.setHeader('Cache-Control', 'private, no-store');

    if (!['GET', 'POST', 'PUT', 'DELETE'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST, PUT, DELETE');
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    // GET - List plans (auto-seeds defaults if none exist) + active subscriber counts
    if (req.method === 'GET') {
      let query = getSupabase()
        .from('commander_membership_plans')
        .select('*')
        .eq('venue_id', venue_id)
        .order('sort_order', { ascending: true })
        .limit(100);

      if (!include_inactive) query = query.eq('is_active', true);

      const [{ data, error }, memberCounts, planSettings] = await Promise.all([
        query,
        fetchActiveMemberCounts(venue_id),
        fetchVenuePlanSettings(venue_id),
      ]);

      if (error) {
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }

      const attachCounts = (list) => (list || []).filter((plan) => !isEarnedRewardPlan(plan)).map((plan) => ({
        ...plan,
        color: normalizeSdColor(plan.color, '#1054AE'),
        active_member_count: memberCounts[String(plan.tier || '').toLowerCase()] || 0,
      }));

      // When the venue has explicitly opted out of Paid Memberships (e.g. Home Game / Charity),
      // do not auto-seed paid plans on GET.
      if ((!data || data.length === 0) && planSettings.paid_memberships_enabled === false) {
        return res.status(200).json({
          success: true,
          data: {
            plans: [],
            member_counts: memberCounts,
            paid_memberships_enabled: false,
            publish_membership_plans: planSettings.publish_membership_plans,
          },
        });
      }

      // A GET is a read. 2026-12-10 (security leftovers): any staff session's
      // read wrote four plans into a room with none. Only owner, manager and
      // admin (who can change plans anyway) seed; everyone else sees the
      // empty list.
      if ((!data || data.length === 0) && !hasRole(_authResult, MANAGER_ROLES)) {
        return res.status(200).json({
          success: true,
          data: {
            plans: [],
            member_counts: memberCounts,
            paid_memberships_enabled: planSettings.paid_memberships_enabled,
            publish_membership_plans: planSettings.publish_membership_plans,
          },
        });
      }

      // Auto-seed default interval plans ONLY for brand-new venues that have zero plans
      // (including inactive plans — prevents unique-key collisions when all plans are deactivated).
      if (!data || data.length === 0) {
        let existingAnyCount = 0;
        if (!include_inactive) {
          const { count: allCount, error: countErr } = await getSupabase()
            .from('commander_membership_plans')
            .select('id', { count: 'exact', head: true })
            .eq('venue_id', venue_id);
          if (countErr) {
            return res.status(500).json({ success: false, error: 'Internal Server Error' });
          }
          existingAnyCount = allCount || 0;
        }

        if (existingAnyCount > 0) {
          return res.status(200).json({
            success: true,
            data: {
              plans: [],
              member_counts: memberCounts,
              paid_memberships_enabled: planSettings.paid_memberships_enabled,
              publish_membership_plans: planSettings.publish_membership_plans,
            },
          });
        }

        const DEFAULT_PLANS = buildDefaultMembershipPlans(venue_id);

        const { data: seeded, error: seedErr } = await getSupabase()
          .from('commander_membership_plans')
          .insert(DEFAULT_PLANS)
          .select()
          .order('sort_order', { ascending: true });

        if (seedErr) {
          console.warn('[Membership] Auto-seed error:', seedErr);
          return res.status(200).json({
            success: true,
            data: {
              plans: [],
              member_counts: memberCounts,
              paid_memberships_enabled: planSettings.paid_memberships_enabled,
              publish_membership_plans: planSettings.publish_membership_plans,
            },
          });
        }
        return res.status(200).json({
          success: true,
          data: {
            plans: attachCounts(seeded),
            member_counts: memberCounts,
            paid_memberships_enabled: planSettings.paid_memberships_enabled,
            publish_membership_plans: planSettings.publish_membership_plans,
          },
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          plans: attachCounts(data),
          member_counts: memberCounts,
          paid_memberships_enabled: planSettings.paid_memberships_enabled,
          publish_membership_plans: planSettings.publish_membership_plans,
        },
      });
    }

    // POST - Create plan (manager/owner only)
    if (req.method === 'POST') {
      const body = req.body || {};
      const postFieldError = fieldsError(body, PLAN_FIELD_RULES);
      if (postFieldError) return res.status(400).json({ success: false, error: postFieldError });
      const rawTier = String(body.tier || '').trim().toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_-]/g, '');
      const name = String(body.name || '').trim();

      if (!rawTier || !name) {
        return res.status(400).json({ success: false, error: 'Tier And Plan Name Are Required' });
      }

      if (isEarnedRewardPlan({ tier: rawTier, name })) {
        return res.status(400).json({ success: false, error: 'Rewards Tiers Are Earned Through Play' });
      }

      const pDaily = parseNullableNumber(body.price_daily, { min: 0 });
      const pWeekly = parseNullableNumber(body.price_weekly, { min: 0 });
      const pMonthly = parseNullableNumber(body.price_monthly, { min: 0 });
      const pYearly = parseNullableNumber(body.price_yearly, { min: 0 });
      const seatOverride = parseNullableNumber(body.seat_fee_override, { min: 0 });
      const seatDisc = parseNullableNumber(body.seat_fee_discount_pct ?? 0, { min: 0, max: 100 });
      const tourneyDisc = parseNullableNumber(body.tournament_discount_pct ?? 0, { min: 0, max: 100 });
      const duoDisc = parseNullableNumber(body.duo_discount_pct ?? 0, { min: 0, max: 100 });
      if (duoDisc.error) return res.status(400).json({ success: false, error: 'Duo Discount Must Be Between 0 And 100%' });
      const compMult = parseNullableNumber(body.comp_multiplier ?? 1.0, { min: 0, max: 100 });
      const guestPasses = parseNullableNumber(body.guest_passes_per_month ?? 0, { min: 0, integer: true });
      const maxMembers = parseNullableNumber(body.max_members, { min: 1, integer: true });
      const sortOrder = parseNullableNumber(body.sort_order ?? 10, { min: 0, integer: true });

      if (!pDaily.ok || !pWeekly.ok || !pMonthly.ok || !pYearly.ok || !seatOverride.ok) {
        return res.status(400).json({ success: false, error: 'Prices Must Be Zero Or Greater' });
      }
      if (!seatDisc.ok || !tourneyDisc.ok) {
        return res.status(400).json({ success: false, error: 'Discounts Must Be Between 0 And 100 Percent' });
      }
      if (!compMult.ok || !guestPasses.ok || !maxMembers.ok || !sortOrder.ok) {
        return res.status(400).json({ success: false, error: 'Invalid Numeric Plan Value' });
      }

      let priceChangePolicy;
      if (body.price_change_policy !== undefined && body.price_change_policy !== null && String(body.price_change_policy).trim() !== '') {
        const candidatePolicy = String(body.price_change_policy).trim().toLowerCase();
        if (!PRICE_CHANGE_POLICIES.includes(candidatePolicy)) {
          return res.status(400).json({ success: false, error: 'Invalid Price Change Policy' });
        }
        priceChangePolicy = candidatePolicy;
      }

      const { color } = body;
      let operationId;
      try {
        operationId = createRequestId(req, venue_id, _authResult, 'commander_membership_plans');
      } catch (error) {
        return res.status(400).json({ success: false, error: error.message });
      }
      const expected = {
        tier: rawTier,
        name,
        description: body.description ? String(body.description).trim() : '',
        color: normalizeSdColor(color, '#1054AE'),
        sort_order: sortOrder.value ?? 10,
        price_daily: pDaily.value ?? null,
        price_weekly: pWeekly.value ?? null,
        price_monthly: pMonthly.value ?? null,
        price_yearly: pYearly.value ?? null,
        seat_fee_override: seatOverride.value ?? null,
        seat_fee_discount_pct: seatDisc.value ?? 0,
        comp_multiplier: compMult.value ?? 1.0,
        priority_waitlist: Boolean(body.priority_waitlist),
        free_food_drinks: Boolean(body.free_food_drinks),
        free_parking: Boolean(body.free_parking),
        guest_passes_per_month: guestPasses.value ?? 0,
        reserved_seating: Boolean(body.reserved_seating),
        tournament_discount_pct: tourneyDisc.value ?? 0,
        duo_discount_pct: duoDisc.value ?? 0,
        custom_perks: sanitizeCustomPerks(body.custom_perks),
        max_members: maxMembers.value ?? null,
        is_active: body.is_active !== false,
        ...(priceChangePolicy !== undefined ? { price_change_policy: priceChangePolicy } : {}),
      };
      const replay = () => replayCreate(getSupabase(), 'commander_membership_plans', operationId, venue_id, expected, 'plan', res);
      if (operationId && await replay()) return;

      // Check duplicate tier at this venue
      const { data: dup, error: dupErr } = await getSupabase()
        .from('commander_membership_plans')
        .select('id')
        .eq('venue_id', venue_id)
        .eq('tier', rawTier)
        .maybeSingle();

      if (dupErr) {
        console.error('[membership-plans] Duplicate tier check error:', dupErr.message || dupErr);
        return res.status(500).json({ success: false, error: 'Database Error' });
      }

      if (dup) {
        if (operationId && dup.id === operationId && await replay()) return;
        return res.status(409).json({ success: false, error: 'A Plan With That Tier Already Exists' });
      }

      const { data, error } = await getSupabase()
        .from('commander_membership_plans')
        .insert({ ...expected, venue_id: parseInt(venue_id, 10), ...(operationId ? { id: operationId } : {}) })
        .select()
        .maybeSingle();

      if (error?.code === '23505') {
        if (operationId && await replay()) return;
        return res.status(409).json({ success: false, error: 'A Plan With That Tier Already Exists' });
      }
      if (error || !data) {
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }
      try {
        await recordStaffAction({
          staff: { ..._authResult, venue_id: Number(venue_id) },
          req,
          category: 'settings',
          action: 'membership_plan_create',
          targetType: 'membership_plan',
          targetId: String(data.id),
          targetName: data.name || data.tier,
          changes: { tier: data.tier, name: data.name, price_daily: data.price_daily, price_weekly: data.price_weekly, price_monthly: data.price_monthly, price_yearly: data.price_yearly },
          message: `Created Membership Plan ${data.name || data.tier}`,
          detail: `Tier: ${data.tier}`,
        });
      } catch { /* best-effort audit */ }
      return res.status(201).json({ success: true, data: { plan: data } });
    }

    // PUT - Update plan (manager/owner only, strict field allowlist)
    if (req.method === 'PUT') {
      if (!id) {
        return res.status(400).json({ success: false, error: 'Plan ID Is Required' });
      }

      const body = req.body || {};
      const putFieldError = fieldsError(body, PLAN_FIELD_RULES);
      if (putFieldError) return res.status(400).json({ success: false, error: putFieldError });
      const updates = {};

      for (const field of PLAN_UPDATE_ALLOWLIST) {
        if (body[field] === undefined) continue;

        if (field === 'name') {
          const trimmed = String(body[field] || '').trim();
          if (!trimmed) {
            return res.status(400).json({ success: false, error: 'Plan Name Cannot Be Empty' });
          }
          updates.name = trimmed;
        } else if (field === 'description') {
          updates.description = body[field] == null ? '' : String(body[field]).trim();
        } else if (field === 'color') {
          updates.color = body[field];
        } else if (NULLABLE_PRICE_FIELDS.has(field)) {
          const parsed = parseNullableNumber(body[field], { min: 0 });
          if (!parsed.ok) {
            return res.status(400).json({ success: false, error: 'Prices Must Be Zero Or Greater' });
          }
          updates[field] = parsed.value;
        } else if (PCT_FIELDS.has(field)) {
          const parsed = parseNullableNumber(body[field], { min: 0, max: 100 });
          if (!parsed.ok) {
            return res.status(400).json({ success: false, error: 'Discounts Must Be Between 0 And 100 Percent' });
          }
          updates[field] = parsed.value ?? 0;
        } else if (field === 'comp_multiplier') {
          const parsed = parseNullableNumber(body[field], { min: 0, max: 100 });
          if (!parsed.ok) {
            return res.status(400).json({ success: false, error: 'Comp Multiplier Must Be Zero Or Greater' });
          }
          updates[field] = parsed.value ?? 1.0;
        } else if (field === 'guest_passes_per_month' || field === 'sort_order') {
          const parsed = parseNullableNumber(body[field], { min: 0, integer: true });
          if (!parsed.ok) {
            return res.status(400).json({ success: false, error: 'Invalid Numeric Plan Value' });
          }
          updates[field] = parsed.value ?? 0;
        } else if (field === 'max_members') {
          const parsed = parseNullableNumber(body[field], { min: 1, integer: true });
          if (!parsed.ok) {
            return res.status(400).json({ success: false, error: 'Max Members Must Be At Least 1 Or Blank' });
          }
          updates[field] = parsed.value;
        } else if (BOOL_FIELDS.has(field)) {
          updates[field] = Boolean(body[field]);
        } else if (field === 'custom_perks') {
          updates[field] = sanitizeCustomPerks(body[field]);
        } else if (field === 'price_change_policy') {
          const policy = String(body[field] || '').trim().toLowerCase();
          if (!PRICE_CHANGE_POLICIES.includes(policy)) {
            return res.status(400).json({ success: false, error: 'Invalid Price Change Policy' });
          }
          updates.price_change_policy = policy;
        }
      }

      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ success: false, error: 'No Valid Fields To Update' });
      }

      if (updates.color !== undefined) updates.color = normalizeSdColor(updates.color, '#1054AE');
      if (isEarnedRewardPlan(updates)) {
        return res.status(400).json({ success: false, error: 'Rewards Tiers Are Earned Through Play' });
      }

      // Inspect previous plan row to record immutable price_history on price changes.
      // Fail closed if a price field is being updated and the existing row cannot be read.
      const touchesPrice = ['price_daily', 'price_weekly', 'price_monthly', 'price_yearly']
        .some((pf) => updates[pf] !== undefined);
      let previousPlan = null;
      try {
        const { data: prevRow, error: prevErr } = await getSupabase()
          .from('commander_membership_plans')
          .select('id, name, tier, price_daily, price_weekly, price_monthly, price_yearly, price_change_policy, price_history, is_active')
          .eq('id', id)
          .eq('venue_id', venue_id)
          .maybeSingle();
        if (prevErr) {
          console.warn('[membership-plans] previous plan lookup error:', prevErr.message || prevErr);
          if (touchesPrice) {
            return res.status(500).json({ success: false, error: 'Failed To Verify Existing Plan Price History' });
          }
        } else if (prevRow && typeof prevRow === 'object' && !Array.isArray(prevRow)) {
          previousPlan = prevRow;
        }
      } catch (prevCatchErr) {
        if (touchesPrice) {
          console.warn('[membership-plans] previous plan lookup exception:', prevCatchErr?.message || prevCatchErr);
          return res.status(500).json({ success: false, error: 'Failed To Verify Existing Plan Price History' });
        }
      }

      const priceFieldsChanged = [];
      if (previousPlan) {
        for (const pf of ['price_daily', 'price_weekly', 'price_monthly', 'price_yearly']) {
          if (updates[pf] === undefined) continue;
          const oldVal = previousPlan[pf] != null ? Number(previousPlan[pf]) : null;
          const newVal = updates[pf] != null ? Number(updates[pf]) : null;
          if (oldVal !== newVal) {
            priceFieldsChanged.push({ field: pf, old_price: oldVal, new_price: newVal });
          }
        }
        if (priceFieldsChanged.length > 0) {
          const priorHistory = Array.isArray(previousPlan.price_history) ? previousPlan.price_history : [];
          const effectivePolicy = updates.price_change_policy || previousPlan.price_change_policy || 'apply_at_next_renewal';
          const changedAt = new Date().toISOString();
          const changedBy = _authResult?.display_name || _authResult?.name || 'Manager';
          const appended = priceFieldsChanged.map((c) => ({
            ...c,
            policy: effectivePolicy,
            changed_at: changedAt,
            changed_by: changedBy,
          }));
          updates.price_history = [...priorHistory, ...appended].slice(-25);
        }
      }
      const expectedRevision = body.expected_updated_at;
      if (expectedRevision != null && (typeof expectedRevision !== 'string' || !Number.isFinite(Date.parse(expectedRevision)))) {
        return res.status(400).json({ success: false, error: 'Invalid Plan Revision' });
      }
      // A same-millisecond replay must not match the previous revision again.
      const updateTime = Math.max(Date.now(), expectedRevision ? Date.parse(expectedRevision) + 1 : 0);
      const query = getSupabase()
        .from('commander_membership_plans')
        .update({ ...updates, updated_at: new Date(updateTime).toISOString() })
        .eq('id', id)
        .eq('venue_id', venue_id);
      if (expectedRevision != null) query.eq('updated_at', expectedRevision);

      let { data, error } = await query.select().maybeSingle();
      if (error?.code === '23514' && error.message?.includes('commander_earned_status_not_saleable')) {
        return res.status(409).json({ success: false, error: 'Rewards Tiers Are Earned Through Play' });
      }
      if (!error && !data && expectedRevision != null) {
        ({ data, error } = await getSupabase().from('commander_membership_plans').select('*')
          .eq('id', id).eq('venue_id', venue_id).maybeSingle());
        if (data && !Object.entries(updates).every(([field, value]) => JSON.stringify(data[field]) === JSON.stringify(value))) {
          return res.status(409).json({ success: false, error: 'This Plan Has Changed. Reopen It Before Saving.' });
        }
      }
      if (error) {
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }
      if (!data) {
        return res.status(404).json({ success: false, error: 'Membership Plan Not Found' });
      }
      try {
        await recordStaffAction({
          staff: { ..._authResult, venue_id: Number(venue_id) },
          req,
          category: 'settings',
          action: priceFieldsChanged.length > 0 ? 'membership_plan_price_update' : 'membership_plan_update',
          targetType: 'membership_plan',
          targetId: String(data.id),
          targetName: data.name || data.tier,
          changes: {
            updated_fields: Object.keys(updates).filter((k) => k !== 'price_history'),
            ...(priceFieldsChanged.length > 0 ? { price_changes: priceFieldsChanged, policy: updates.price_change_policy || previousPlan?.price_change_policy || 'apply_at_next_renewal' } : {}),
          },
          message: `Updated Membership Plan ${data.name || data.tier}`,
          detail: priceFieldsChanged.length > 0
            ? priceFieldsChanged.map((c) => `${c.field}: ${c.old_price ?? 'None'} -> ${c.new_price ?? 'None'}`).join(', ')
            : `Updated ${Object.keys(updates).join(', ')}`,
        });
      } catch { /* best-effort audit */ }
      const updatedPlanResponse = { success: true, data: { plan: data } };
      return res.status(200).json(updatedPlanResponse);
    }

    // DELETE - Soft deactivate (manager/owner only)
    if (req.method === 'DELETE') {
      if (!id) {
        return res.status(400).json({ success: false, error: 'Plan ID Is Required' });
      }

      const { data, error } = await getSupabase()
        .from('commander_membership_plans')
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('venue_id', venue_id)
        .select()
        .maybeSingle();

      if (error) {
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }
      if (!data) {
        return res.status(404).json({ success: false, error: 'Membership Plan Not Found' });
      }
      try {
        await recordStaffAction({
          staff: { ..._authResult, venue_id: Number(venue_id) },
          req,
          category: 'settings',
          action: 'membership_plan_deactivate',
          targetType: 'membership_plan',
          targetId: String(data.id),
          targetName: data.name || data.tier,
          changes: { is_active: false },
          message: `Deactivated Membership Plan ${data.name || data.tier}`,
          detail: `Tier: ${data.tier}`,
        });
      } catch { /* best-effort audit */ }
      return res.status(200).json({ success: true, data: { plan: data } });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[pages/api/commander/membership-plans.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
