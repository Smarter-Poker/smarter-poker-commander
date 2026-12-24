import { randomUUID } from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager, guardStaff } from '../../../src/lib/commander/auth';
import { guardStaffOrTvRead, DEVICE_CREDENTIAL_HEADER } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { hasRole, MANAGER_ROLES, CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { DEFAULT_REWARD_RULES, parseRewardRules } from '../../../src/lib/commander/venueRewards';
import { ruleChangeAuthor } from '../../../src/lib/commander/rewardRuleHistory';
import { readMemberPlayRewards } from '../../../src/lib/commander/sisterClubs';
import { syncTierAndAlert } from '../../../src/lib/commander/hostAlerts';

const RULES_TABLE = 'commander_venue_reward_rules';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let client;
function database() {
  return client ||= createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    requireServiceRoleKey('memberships/rewards'),
  );
}

function sendSuccess(res, data) {
  return res.status(200).json({ success: true, data });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['GET', 'PUT', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, PUT, POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  const reading = req.method === 'GET';
  if (!applyRateLimit(req, res, reading ? LIMITS.read : LIMITS.write)) return;
  const { venue_id, member_id } = req.query;
  if (typeof venue_id !== 'string' || !/^[1-9]\d{0,15}$/.test(venue_id) || !Number.isSafeInteger(Number(venue_id))) {
    return res.status(400).json({ success: false, error: 'A Valid Venue ID Is Required' });
  }
  try {
    const db = database();
    const isDeviceRoomRead = reading && member_id === undefined && Boolean(req.headers?.[DEVICE_CREDENTIAL_HEADER]);
    const staff = isDeviceRoomRead
      ? await guardStaffOrTvRead(req, res, database, { allowKinds: ['tv', 'kiosk', 'tablet'] })
      : reading || req.method === 'POST'
        ? await guardStaff(req, res)
        : await guardManager(req, res, venue_id);
    if (!staff || denyCrossVenue(res, staff, { venue_id }, 'Venue')) return;

    // POST - Acknowledge a member's tier-up milestone banner (staff auth).
    if (req.method === 'POST') {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Member Rewards')) return;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      if (body.action !== 'acknowledge_tier_event' || typeof body.event_id !== 'string' || !UUID.test(body.event_id)) {
        return res.status(400).json({ success: false, error: 'A Valid Tier Event ID Is Required' });
      }
      const { error: ackErr } = await db
        .from('commander_reward_tier_events')
        .update({ acknowledged_at: new Date().toISOString() })
        .eq('id', body.event_id)
        .eq('venue_id', Number(venue_id));
      if (ackErr) throw ackErr;
      return sendSuccess(res, { acknowledged: true, event_id: body.event_id });
    }

    if (reading && member_id !== undefined) {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Member Rewards')) return;
      if (typeof member_id !== 'string' || !UUID.test(member_id)) {
        return res.status(400).json({ success: false, error: 'A Valid Member ID Is Required' });
      }
      const { data, error } = await readMemberPlayRewards(db, Number(venue_id), member_id);
      if (error) throw error;
      if (!data) return res.status(404).json({ success: false, error: 'Member Not Found At This Venue' });

      // Non-blocking: sync deduplicated tier-up milestone and recent adjustments.
      const recentTierUp = await syncTierAndAlert(db, {
        venueId: Number(venue_id),
        memberId: member_id,
        earned: data,
      });
      let recentAdjustments = [];
      try {
        const adjQuery = db
          .from('commander_reward_point_adjustments')
          .select('id, points_delta, floor_tier, floor_expires_at, source, reason, created_by_name, created_at')
          .eq('venue_id', Number(venue_id))
          .eq('member_id', member_id);
        if (typeof adjQuery.order === 'function') {
          const { data: adjRows, error: adjErr } = await adjQuery.order('created_at', { ascending: false }).limit(10);
          if (!adjErr && Array.isArray(adjRows)) recentAdjustments = adjRows;
        }
      } catch { /* non-fatal if table or mock omits adjustments */ }

      let tierLabels = null;
      try {
        const ruleQuery = db
          .from(RULES_TABLE)
          .select('standard_label, gold_label, platinum_label, vip_label, tier5_label')
          .eq('venue_id', Number(venue_id));
        if (typeof ruleQuery.maybeSingle === 'function') {
          const { data: ruleRow, error: ruleErr } = await ruleQuery.maybeSingle();
          if (ruleErr) {
            console.warn('[memberships/rewards] tier labels lookup warning:', ruleErr.message || ruleErr);
          } else if (ruleRow && typeof ruleRow === 'object') {
            tierLabels = {
              Standard: ruleRow.standard_label || 'Standard',
              Gold: ruleRow.gold_label || 'Gold',
              Platinum: ruleRow.platinum_label || 'Platinum',
              VIP: ruleRow.vip_label || 'VIP',
              Tier5: ruleRow.tier5_label || 'Tier 5 (Elite)',
            };
          }
        }
      } catch { /* non-fatal if mock omits rule lookup */ }

      let seasonArchives = [];
      try {
        const archQuery = db
          .from('commander_reward_season_archives')
          .select('cadence_bucket, final_points, final_tier, final_tier_label, carryover_points, soft_landing_tier, archived_at')
          .eq('venue_id', Number(venue_id))
          .eq('member_id', member_id);
        if (typeof archQuery.order === 'function') {
          const { data: archRows, error: archErr } = await archQuery.order('archived_at', { ascending: false }).limit(12);
          if (!archErr && Array.isArray(archRows)) seasonArchives = archRows;
        }
      } catch { /* non-fatal if mock omits archives */ }

      return sendSuccess(res, {
        ...data,
        ...(recentTierUp ? { recent_tier_up: recentTierUp } : {}),
        ...(recentAdjustments.length > 0 ? { recent_adjustments: recentAdjustments } : {}),
        ...(seasonArchives.length > 0 ? { season_archives: seasonArchives } : {}),
        ...(tierLabels ? { tier_labels: tierLabels } : {}),
        can_adjust: hasRole(staff, CASHIER_VIEW_ROLES),
        requires_manager_pin: !hasRole(staff, MANAGER_ROLES),
      });
    }

    if (reading) {
      const { data, error } = await db.from(RULES_TABLE).select('*').eq('venue_id', venue_id).maybeSingle();
      if (error) throw error;
      return sendSuccess(res, {
        configured: Boolean(data),
        rules: data
          ? { ...DEFAULT_REWARD_RULES, ...data }
          : { ...DEFAULT_REWARD_RULES, enabled: false, revision: null },
        can_edit: !staff.isTvDevice && !staff.isDeviceCredential && hasRole(staff, MANAGER_ROLES),
      });
    }

    const rules = parseRewardRules(req.body);
    const revision = req.body?.expected_revision;
    if (!rules || (revision !== null && (typeof revision !== 'string' || !UUID.test(revision)))) {
      return res.status(400).json({ success: false, error: 'Enter A Valid Hourly Rate, Tier Names, And Increasing Tier Thresholds' });
    }
    const changes = { ...rules, revision: randomUUID() };
    // Who made the change travels with the update; the version-history trigger
    // records it with the replaced row and clears it (20261214184912).
    const write = revision === null
      ? db.from(RULES_TABLE).insert({ venue_id: Number(venue_id), ...changes })
      : db.from(RULES_TABLE).update({ ...changes, ...ruleChangeAuthor(staff, 'rules') }).eq('venue_id', venue_id).eq('revision', revision);
    const { data, error } = await write.select('*').maybeSingle();
    if (error?.code !== '23505' && error) throw error;
    if (!data) return res.status(409).json({ success: false, error: 'Rewards Rules Changed. Reload Before Saving.' });

    // Best-effort audit log for every rewards rule or template update.
    try {
      await recordStaffAction({
        staff,
        req,
        category: 'settings',
        action: revision === null ? 'rewards_program_create' : 'rewards_rules_update',
        targetType: 'venue_reward_rules',
        targetId: String(venue_id),
        targetName: data.program_name || 'Earned Venue Rewards',
        changes: {
          enabled: rules.enabled,
          template_key: rules.template_key ?? null,
          program_name: rules.program_name ?? null,
          tier_count: rules.tier_count ?? 4,
          points_per_hour: rules.points_per_hour,
          gold_points: rules.gold_points,
          platinum_points: rules.platinum_points,
          vip_points: rules.vip_points,
          tier5_points: rules.tier5_points ?? null,
          reset_cadence: rules.reset_cadence ?? 'lifetime',
          points_per_tournament: rules.points_per_tournament ?? 0,
          promo_multiplier: rules.promo_multiplier ?? 1,
        },
        message: revision === null ? 'Created Earned Venue Rewards Program' : 'Updated Earned Venue Rewards Rules',
        detail: `${data.program_name || 'Earned Venue Rewards'} (${rules.enabled ? 'Enabled' : 'Disabled'})`,
      });
    } catch { /* audit is best-effort and never blocks saved rules */ }

    // Best-effort refresh of cached earned_* snapshots after rule changes.
    try {
      if (typeof db.rpc === 'function') {
        const { error: bfErr } = await db.rpc('commander_backfill_venue_earned_snapshots', { p_venue: Number(venue_id) });
        if (bfErr) console.warn('[memberships/rewards] snapshot backfill warning:', bfErr.message || bfErr);
      }
    } catch { /* non-fatal */ }

    return sendSuccess(res, { configured: true, rules: { ...DEFAULT_REWARD_RULES, ...data }, can_edit: true });
  } catch (error) {
    reportApiError(error, req);
    return res.status(500).json({ success: false, error: 'Could Not Verify Venue Rewards' });
  }
}
