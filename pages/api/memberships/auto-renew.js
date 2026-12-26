/**
 * Auto-Renewing Club Memberships API
 * GET  /api/commander/memberships/auto-renew?venue_id=...
 * POST /api/commander/memberships/auto-renew
 *   Body: { venue_id, plan_id, auto_renew_enabled, grace_period_days?, reminder_days_before?, billing_cycle? }
 *
 * Persists per-plan auto-renew enrollment rules inside
 * `commander_venue_settings.desk_customization.tc_config.membership_auto_renew`
 * and writes an immutable audit record to `commander_audit_logs`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { isEarnedRewardPlan } from '../../../src/lib/commander/venueRewards';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

const VALID_CYCLES = ['daily', 'weekly', 'monthly', 'yearly'];
const CYCLE_META = {
  daily: { cadenceDays: 1, label: 'Daily', defaultGrace: 1, defaultReminder: 0 },
  weekly: { cadenceDays: 7, label: 'Weekly', defaultGrace: 3, defaultReminder: 2 },
  monthly: { cadenceDays: 30, label: 'Monthly', defaultGrace: 7, defaultReminder: 5 },
  yearly: { cadenceDays: 365, label: 'Yearly', defaultGrace: 14, defaultReminder: 14 },
};
const WRITE_ROLES = ['owner', 'manager', 'admin'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('memberships/auto-renew');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function resolveBillingCycle(plan, explicitCycle) {
  const raw = String(explicitCycle || '').trim().toLowerCase();
  if (VALID_CYCLES.includes(raw)) return raw;
  const tier = String(plan?.tier || '').trim().toLowerCase();
  if (VALID_CYCLES.includes(tier)) return tier;
  if (plan?.price_daily != null) return 'daily';
  if (plan?.price_weekly != null) return 'weekly';
  if (plan?.price_yearly != null) return 'yearly';
  return 'monthly';
}

function clampInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/**
 * Pure helper computing renewal cadence, grace period days, reminder lead time,
 * and first-party self-renewal portal path for a membership plan.
 */
export function buildAutoRenewConfig(plan, billingCycle) {
  const safePlan = plan && typeof plan === 'object' ? plan : {};
  const cycle = resolveBillingCycle(safePlan, billingCycle);
  const meta = CYCLE_META[cycle] || CYCLE_META.monthly;

  const planId = safePlan.id != null ? String(safePlan.id) : null;
  const tier = String(safePlan.tier || cycle).trim().toLowerCase() || cycle;
  const planKey = planId || tier;
  const venueQuery = safePlan.venue_id != null
    ? `venue=${encodeURIComponent(String(safePlan.venue_id))}&`
    : '';

  const gracePeriodDays = clampInt(safePlan.grace_period_days, meta.defaultGrace, 0, 60);
  const reminderDaysBefore = clampInt(safePlan.reminder_days_before, meta.defaultReminder, 0, 30);

  return {
    plan_id: planId,
    tier,
    plan_name: String(safePlan.name || `${meta.label} Membership`).trim(),
    billing_cycle: cycle,
    cadence_days: meta.cadenceDays,
    cadence_label: meta.label,
    auto_renew_enabled: Boolean(safePlan.auto_renew_enabled),
    grace_period_days: gracePeriodDays,
    reminder_days_before: reminderDaysBefore,
    self_renewal_path: `/commander/kiosk?${venueQuery}mode=renew&plan=${encodeURIComponent(planKey)}`,
  };
}

function extractSavedAutoRenewMap(deskCustomization) {
  const desk = deskCustomization && typeof deskCustomization === 'object' ? deskCustomization : {};
  const tcConfig = desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
  const map = tcConfig.membership_auto_renew && typeof tcConfig.membership_auto_renew === 'object'
    ? tcConfig.membership_auto_renew
    : {};
  return map;
}

async function writeAutoRenewAudit(supabase, { venueId, staff, planId, config }) {
  try {
    let staffId = null;
    let userId = staff?.user_id || staff?.linked_user_id || null;
    if (staff?.id) {
      const { data: staffRow, error: staffErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();
      if (staffErr) {
        console.warn('[AutoRenew] Staff lookup warning:', staffErr.message || staffErr);
      }
      if (staffRow?.id) {
        staffId = staffRow.id;
      } else if (!userId) {
        userId = staff.id;
      }
    }

    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staffId,
      user_id: userId,
      actor_type: 'staff',
      action: 'membership_auto_renew_update',
      action_category: 'settings',
      target_type: 'membership_plan',
      target_id: String(planId),
      metadata: {
        auto_renew_enabled: config.auto_renew_enabled,
        billing_cycle: config.billing_cycle,
        grace_period_days: config.grace_period_days,
        reminder_days_before: config.reminder_days_before,
        staff_role: staff?.role || 'staff',
      },
    });
    if (auditErr) {
      console.warn('[AutoRenew] Audit insert warning:', auditErr.message || auditErr);
    }
  } catch (err) {
    console.warn('[AutoRenew] Audit insert exception:', err?.message || err);
  }
}

// Auth: STAFF (GET via guardStaff, POST via guardWriteStaff + denyCrossVenue)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = req.method === 'GET'
      ? await guardStaff(req, res)
      : await guardWriteStaff(req, res);
    if (!staff) return;

    const rawVenueId = req.method === 'GET' ? req.query?.venue_id : (req.body?.venue_id ?? req.query?.venue_id);
    const venueId = rawVenueId || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Membership Auto-Renew')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Membership Auto-Renew')) return;
      const [settingsRes, plansRes, membersRes] = await Promise.all([
        supabase
          .from('commander_venue_settings')
          .select('desk_customization, updated_at')
          .eq('venue_id', venueId)
          .maybeSingle(),
        supabase
          .from('commander_membership_plans')
          .select('id, venue_id, tier, name, price_daily, price_weekly, price_monthly, price_yearly, price_change_policy, price_history, is_active, sort_order')
          .eq('venue_id', venueId)
          .order('sort_order', { ascending: true })
          .limit(100),
        readAllPages(
          () => supabase
            .from('commander_members')
            .select('id, membership_tier, membership_status')
            .eq('venue_id', venueId)
            .eq('membership_status', 'active'),
          { maxRows: 100000 }
        ).then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error })),
      ]);

      if (settingsRes.error) {
        console.warn('[AutoRenew] Settings fetch error:', settingsRes.error.message || settingsRes.error);
        return res.status(500).json({ success: false, error: 'Failed To Load Auto-Renew Settings' });
      }
      if (plansRes.error) {
        console.warn('[AutoRenew] Plans fetch error:', plansRes.error.message || plansRes.error);
        return res.status(500).json({ success: false, error: 'Failed To Load Membership Plans' });
      }
      if (membersRes.error) {
        console.warn('[AutoRenew] Members fetch error:', membersRes.error.message || membersRes.error);
        return res.status(500).json({ success: false, error: 'Failed To Load Active Member Counts' });
      }

      const savedMap = extractSavedAutoRenewMap(settingsRes.data?.desk_customization);
      const memberCounts = {};
      for (const m of membersRes.data || []) {
        const tierKey = String(m.membership_tier || '').trim().toLowerCase();
        if (!tierKey) continue;
        memberCounts[tierKey] = (memberCounts[tierKey] || 0) + 1;
      }

      const planRows = (plansRes.data || []).filter((plan) => !isEarnedRewardPlan(plan));
      const configs = {};
      let enabledPlans = 0;
      let coveredMembers = 0;

      const plans = planRows.map((plan) => {
        const key = String(plan.id);
        const saved = savedMap[key] && typeof savedMap[key] === 'object' ? savedMap[key] : {};
        const merged = buildAutoRenewConfig(
          {
            ...plan,
            auto_renew_enabled: Boolean(saved.auto_renew_enabled),
            grace_period_days: saved.grace_period_days,
            reminder_days_before: saved.reminder_days_before,
          },
          saved.billing_cycle
        );
        const activeCount = memberCounts[String(plan.tier || '').toLowerCase()] || 0;
        const enriched = {
          ...merged,
          is_active: plan.is_active !== false,
          active_member_count: activeCount,
          price_change_policy: plan.price_change_policy || 'apply_at_next_renewal',
          price_history: Array.isArray(plan.price_history) ? plan.price_history : [],
          updated_at: saved.updated_at || null,
        };
        configs[key] = enriched;
        if (enriched.auto_renew_enabled) {
          enabledPlans += 1;
          coveredMembers += activeCount;
        }
        return enriched;
      });

      const totalActiveMembers = (membersRes.data || []).length;

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          plans,
          configs,
          self_renewal_portal_path: `/commander/kiosk?venue=${encodeURIComponent(String(venueId))}&mode=renew`,
          summary: {
            total_plans: plans.length,
            enabled_plans: enabledPlans,
            active_members: totalActiveMembers,
            covered_members: coveredMembers,
          },
        },
      });
    }

    // POST - Toggle / update auto-renew configuration for a plan
    if (!WRITE_ROLES.includes(String(staff.role || '').toLowerCase())) {
      return res.status(403).json({ success: false, error: 'Manager Or Owner Role Required' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const planId = body.plan_id != null ? String(body.plan_id).trim() : '';
    if (!planId) {
      return res.status(400).json({ success: false, error: 'Plan ID Is Required' });
    }
    if (typeof body.auto_renew_enabled !== 'boolean') {
      return res.status(400).json({ success: false, error: 'Auto-Renew Enabled Flag Must Be True Or False' });
    }

    if (body.grace_period_days !== undefined) {
      const gp = Number(body.grace_period_days);
      if (!Number.isFinite(gp) || gp < 0 || gp > 60) {
        return res.status(400).json({ success: false, error: 'Grace Period Days Must Be Between 0 And 60' });
      }
    }
    if (body.reminder_days_before !== undefined) {
      const rem = Number(body.reminder_days_before);
      if (!Number.isFinite(rem) || rem < 0 || rem > 30) {
        return res.status(400).json({ success: false, error: 'Reminder Days Before Must Be Between 0 And 30' });
      }
    }

    const [planRes, settingsRes] = await Promise.all([
      supabase
        .from('commander_membership_plans')
        .select('id, venue_id, tier, name, price_daily, price_weekly, price_monthly, price_yearly, is_active')
        .eq('id', planId)
        .eq('venue_id', venueId)
        .maybeSingle(),
      supabase
        .from('commander_venue_settings')
        .select(DESK_VERSION_COLUMNS)
        .eq('venue_id', venueId)
        .maybeSingle(),
    ]);

    if (planRes.error) {
      console.warn('[AutoRenew] Plan lookup error:', planRes.error.message || planRes.error);
      return res.status(500).json({ success: false, error: 'Failed To Verify Membership Plan' });
    }
    if (!planRes.data || isEarnedRewardPlan(planRes.data)) {
      return res.status(404).json({ success: false, error: 'Membership Plan Not Found' });
    }
    if (settingsRes.error) {
      console.warn('[AutoRenew] Settings read error:', settingsRes.error.message || settingsRes.error);
      return res.status(500).json({ success: false, error: 'Failed To Read Venue Settings' });
    }

    const nowIso = new Date().toISOString();
    const currentDesk =
      settingsRes.data?.desk_customization && typeof settingsRes.data.desk_customization === 'object'
        ? { ...settingsRes.data.desk_customization }
        : {};
    const currentTcConfig =
      currentDesk.tc_config && typeof currentDesk.tc_config === 'object'
        ? { ...currentDesk.tc_config }
        : {};
    const currentMap = extractSavedAutoRenewMap(currentDesk);
    const prevPlanCfg = currentMap[planId] && typeof currentMap[planId] === 'object' ? currentMap[planId] : {};

    const nextConfig = buildAutoRenewConfig(
      {
        ...planRes.data,
        auto_renew_enabled: body.auto_renew_enabled,
        grace_period_days: body.grace_period_days !== undefined ? body.grace_period_days : prevPlanCfg.grace_period_days,
        reminder_days_before: body.reminder_days_before !== undefined ? body.reminder_days_before : prevPlanCfg.reminder_days_before,
      },
      body.billing_cycle || prevPlanCfg.billing_cycle
    );

    const persistedEntry = {
      ...nextConfig,
      updated_at: nowIso,
      updated_by: staff.id || null,
    };

    // 2026-12-10 (lane CMD-RPC): the plan map was merged from the copy read,
    // so it is patched onto that version only (409 when another save landed in
    // between), and nothing else in desk_customization is rewritten.
    const deskSave = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: settingsRes.data || null,
      path: ['tc_config', 'membership_auto_renew'],
      value: { ...currentMap, [planId]: persistedEntry },
      updatedBy: staff.id || null,
    });
    if (deskSave.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
    const upsertErr = deskSave.error || null;

    if (upsertErr) {
      console.warn('[AutoRenew] Settings upsert error:', upsertErr.message || upsertErr);
      return res.status(500).json({ success: false, error: 'Failed To Save Auto-Renew Configuration' });
    }

    await writeAutoRenewAudit(supabase, {
      venueId,
      staff,
      planId,
      config: persistedEntry,
    });

    return res.status(200).json({
      success: true,
      data: {
        plan_id: planId,
        config: persistedEntry,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[pages/api/memberships/auto-renew.js]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
