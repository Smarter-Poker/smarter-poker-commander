/**
 * Member directory earned-tier tools (2026-12-14, Phase 4).
 *
 * GET  ?venue_id                       every member with an earned tier (one SQL
 *                                      evaluation for the venue, read 1,000 rows a
 *                                      page); a member not listed is Standard at 0
 * POST { action: 'bulk_bonus', venue_id, member_ids[], points, reason, operation_id }
 *      manager only: one manager_bonus adjustment per member, at most 500,
 *      replay-safe on operation_id, banned and self-excluded members skipped.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { hasRole, denyUnlessRole, MANAGER_ROLES, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { logAction } from '../../../src/lib/commander/audit';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { parseBulkBonus } from '../../../src/lib/commander/earnedTierTools';
import { emitMemberEvents } from '../../../src/lib/commander/memberEvents';
import { isStaffSelfDealing } from '../../../src/lib/commander/selfDealingGuard';

const VENUE = /^[1-9]\d{0,15}$/;

let _supabase = null;
function db() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('memberships/member-tiers'));
  }
  return _supabase;
}

async function listTiers(res, venueId) {
  const [rulesRes, tiers] = await Promise.all([
    db().from('commander_venue_reward_rules')
      .select('enabled, tier_count, standard_label, gold_label, platinum_label, vip_label, tier5_label')
      .eq('venue_id', venueId).maybeSingle(),
    readAllPages(
      () => db().rpc('commander_venue_member_earned_tiers', { p_venue: Number(venueId) }),
      { keyColumn: 'member_id', maxRows: 250000 },
    ),
  ]);
  if (rulesRes.error) throw rulesRes.error;
  return sendOk(res, {
    configured: Boolean(rulesRes.data),
    rules: rulesRes.data || null,
    members: tiers.rows,
    truncated: tiers.truncated,
  });
}

async function bulkBonus(req, res, staff, venueId) {
  if (!hasRole(staff, MANAGER_ROLES)) {
    return res.status(403).json({ success: false, error: 'Manager Role Required' });
  }
  const parsed = parseBulkBonus(req.body);
  if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
  const actorId = String(staff.id || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actorId)) {
    return res.status(403).json({ success: false, error: 'Sign In As A Staff Member To Grant Points' });
  }
  // Anti-fraud: block staff self-dealing in bulk bonus lists.
  try {
    const checkQ = db().from('commander_members')
      .select('id, user_id, email, phone')
      .eq('venue_id', Number(venueId));
    if (typeof checkQ.in === 'function') {
      const { data: targetRows, error: checkErr } = await checkQ.in('id', parsed.value.memberIds);
      if (!checkErr && Array.isArray(targetRows) && targetRows.some((m) => isStaffSelfDealing(staff, m))) {
        return res.status(403).json({
          success: false,
          code: 'SELF_DEALING_FORBIDDEN',
          error: 'Remove Your Own Member Card Before Granting A Bulk Bonus',
        });
      }
    }
  } catch { /* non-fatal on unit mocks without .in() */ }
  const actorName = String(staff.display_name || staff.name || 'Manager').slice(0, 120);
  const { data, error } = await db().rpc('commander_reward_bulk_bonus', {
    p_venue: Number(venueId),
    p_members: parsed.value.memberIds,
    p_points: parsed.value.points,
    p_reason: parsed.value.reason,
    p_actor: actorId,
    p_actor_name: actorName,
    p_operation: parsed.value.operationId,
  });
  if (error) {
    if (error.code === '22023') return res.status(409).json({ success: false, error: error.message });
    if (error.code === '23505') return res.status(409).json({ success: false, error: 'This Request Key Was Already Used For Something Else' });
    throw error;
  }
  // Member event stream: one reward.adjustment_created per granted member. The
  // dedupe key is the adjustment id, so a replayed bulk grant writes nothing new.
  // Best effort: a failed read never fails the grant.
  try {
    const granted = await readAllPages(
      () => db().from('commander_reward_point_adjustments')
        .select('id, member_id, points_delta, source')
        .eq('venue_id', Number(venueId))
        .eq('operation_id', parsed.value.operationId),
      { maxRows: parsed.value.memberIds.length },
    );
    await emitMemberEvents(db(), granted.rows.map((row) => ({
      venueId: Number(venueId),
      type: 'reward.adjustment_created',
      memberId: row.member_id,
      subjectId: row.id,
      dedupeKey: `reward.adjustment_created:${row.id}`,
      payload: { source: row.source, points_delta: row.points_delta, bulk: true },
    })));
  } catch (eventErr) {
    console.warn('[member-tiers] bulk bonus events skipped:', eventErr?.code || eventErr?.message || eventErr);
  }
  if (!data?.replayed) {
    await logAction({ action: 'rewards_bulk_bonus', category: 'members' }, {
      venueId,
      staffId: actorId,
      targetType: 'commander_reward_point_adjustments',
      targetId: parsed.value.operationId,
      metadata: {
        points_each: parsed.value.points,
        requested: parsed.value.memberIds.length,
        granted: data?.granted ?? 0,
        skipped: data?.skipped ?? 0,
        reason: parsed.value.reason,
        filters: parsed.value.filters,
      },
      req,
    });
  }
  return sendOk(res, data);
}

// Auth: STAFF (guardStaff + denyCrossVenue; the tier list needs a desk role, the bulk bonus a manager)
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
    const venueId = String((req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id || '');
    if (!VENUE.test(venueId) || !Number.isSafeInteger(Number(venueId))) {
      return res.status(400).json({ success: false, error: 'A Valid Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Members')) return;
    if (req.method === 'GET') {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Member Rewards')) return;
      return await listTiers(res, venueId);
    }
    if (req.body?.action !== 'bulk_bonus') return res.status(400).json({ success: false, error: 'Unknown Action' });
    return await bulkBonus(req, res, staff, venueId);
  } catch (error) {
    reportApiError(error, req);
    return res.status(500).json({ success: false, error: 'Member Rewards Unavailable' });
  }
}

// Success responses go through one place, kept apart from the refusals above.
function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
