/**
 * Member Earned Rewards Adjustments API (Manager Bonus Points & VIP Status Match)
 * GET  /api/commander/memberships/reward-adjustments?venue_id=...&member_id=...
 * POST /api/commander/memberships/reward-adjustments (Manager/Owner + PIN Override supported)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, verifyStaffSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue, isSameVenue } from '../../../src/lib/commander/venueScope';
import { hasRole, MANAGER_ROLES, CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { ALL_REWARD_TIERS } from '../../../src/lib/commander/venueRewards';
import { readMemberPlayRewards } from '../../../src/lib/commander/sisterClubs';
import { syncTierAndAlert } from '../../../src/lib/commander/hostAlerts';
import { emitMemberEvent } from '../../../src/lib/commander/memberEvents';
import { isStaffSelfDealing } from '../../../src/lib/commander/selfDealingGuard';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_SOURCES = new Set(['manager_bonus', 'status_match', 'promo_bonus', 'correction']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('memberships/reward-adjustments');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function resolveManagerStaff(req, terminalStaff, targetVenueIdStr) {
  const rawOverride = req.headers?.['x-staff-override'] || req.body?.override_staff_session;
  if (!rawOverride) {
    return { staff: terminalStaff };
  }
  const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
  const verified = await verifyStaffSession({ headers: { 'x-staff-session': serialized } });
  if (!verified?.staff) {
    return { error: { status: 403, message: 'Invalid Or Expired Manager Override Session' } };
  }
  if (!isSameVenue(verified.staff, { venue_id: targetVenueIdStr })) {
    return { error: { status: 403, message: 'Override Staff Is Not Authorized For This Venue' } };
  }
  return { staff: verified.staff };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  const reading = req.method === 'GET';
  if (!applyRateLimit(req, res, reading ? LIMITS.read : LIMITS.write)) return;

  try {
    const staff = await guardStaff(req, res);
    if (!staff) return;

    const venueIdRaw = reading ? req.query?.venue_id : (req.body?.venue_id ?? req.query?.venue_id);
    const memberId = reading ? req.query?.member_id : (req.body?.member_id ?? req.query?.member_id);
    const venueIdStr = String(venueIdRaw ?? staff.venue_id ?? '');

    if (!/^[1-9]\d{0,15}$/.test(venueIdStr) || !Number.isSafeInteger(Number(venueIdStr))) {
      return res.status(400).json({ success: false, error: 'A Valid Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueIdStr }, 'Venue')) return;

    if (typeof memberId !== 'string' || !UUID.test(memberId)) {
      return res.status(400).json({ success: false, error: 'A Valid Member ID Is Required' });
    }

    const venueId = Number(venueIdStr);
    const db = getSupabase();

    if (reading) {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Member Rewards')) return;
      const { data: rows, error } = await db
        .from('commander_reward_point_adjustments')
        .select('id, venue_id, member_id, points_delta, floor_tier, floor_expires_at, source, reason, created_by_staff_id, created_by_name, created_at')
        .eq('venue_id', venueId)
        .eq('member_id', memberId)
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) throw error;
      return res.status(200).json({ success: true, data: { adjustments: rows || [] } });
    }

    // POST - Manager/Owner write (supports PIN override via x-staff-override).
    const resolved = await resolveManagerStaff(req, staff, venueIdStr);
    if (resolved.error) {
      return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
    }
    const actor = resolved.staff;
    if (!hasRole(actor, MANAGER_ROLES)) {
      return res.status(403).json({
        success: false,
        error: 'Manager Or Owner Authorization Is Required To Adjust Reward Points Or Status Match',
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const pointsDelta = body.points_delta !== undefined && body.points_delta !== null && body.points_delta !== ''
      ? Number(body.points_delta)
      : 0;
    if (!Number.isSafeInteger(pointsDelta) || pointsDelta < -1000000 || pointsDelta > 1000000) {
      return res.status(400).json({ success: false, error: 'Points Adjustment Must Be A Whole Number Between -1,000,000 And 1,000,000' });
    }

    let floorTier = null;
    if (body.floor_tier !== undefined && body.floor_tier !== null && String(body.floor_tier).trim() !== '') {
      const candidate = String(body.floor_tier).trim();
      if (!ALL_REWARD_TIERS.includes(candidate) || candidate === 'Standard') {
        return res.status(400).json({ success: false, error: 'Select A Valid Status Match Tier' });
      }
      floorTier = candidate;
    }

    if (pointsDelta === 0 && !floorTier) {
      return res.status(400).json({ success: false, error: 'Enter Bonus Points Or Choose A Status Match Tier' });
    }

    let floorExpiresAt = null;
    if (floorTier && body.floor_expires_days !== undefined && body.floor_expires_days !== null && body.floor_expires_days !== '') {
      const days = Number(body.floor_expires_days);
      if (!Number.isSafeInteger(days) || days < 1 || days > 1825) {
        return res.status(400).json({ success: false, error: 'Status Match Duration Must Be Between 1 And 1,825 Days' });
      }
      floorExpiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    } else if (floorTier && typeof body.floor_expires_at === 'string' && body.floor_expires_at.trim()) {
      const parsed = Date.parse(body.floor_expires_at);
      if (!Number.isFinite(parsed) || parsed <= Date.now()) {
        return res.status(400).json({ success: false, error: 'Status Match Expiration Must Be A Future Date' });
      }
      floorExpiresAt = new Date(parsed).toISOString();
    }

    const rawSource = typeof body.source === 'string' ? body.source.trim().toLowerCase() : (floorTier ? 'status_match' : 'manager_bonus');
    const source = VALID_SOURCES.has(rawSource) ? rawSource : (floorTier ? 'status_match' : 'manager_bonus');
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 240) : '';
    if (!reason) {
      return res.status(400).json({ success: false, error: 'A Reason Is Required For Rewards Adjustments' });
    }

    // Verify member belongs to this venue and block staff self-dealing.
    const { data: member, error: memberErr } = await db
      .from('commander_members')
      .select('id, venue_id, first_name, last_name, user_id, email, phone')
      .eq('id', memberId)
      .eq('venue_id', venueId)
      .maybeSingle();
    if (memberErr) throw memberErr;
    if (!member) {
      return res.status(404).json({ success: false, error: 'Member Not Found At This Venue' });
    }
    if (isStaffSelfDealing(actor, member)) {
      return res.status(403).json({
        success: false,
        code: 'SELF_DEALING_FORBIDDEN',
        error: 'Staff Cannot Award Bonus Points Or Status Matches To Their Own Member Card',
      });
    }

    const actorName = actor.display_name || actor.name || 'Manager';
    const { data: inserted, error: insErr } = await db
      .from('commander_reward_point_adjustments')
      .insert({
        venue_id: venueId,
        member_id: memberId,
        points_delta: pointsDelta,
        floor_tier: floorTier,
        floor_expires_at: floorExpiresAt,
        source,
        reason,
        created_by_staff_id: UUID.test(String(actor.id || '')) ? actor.id : null,
        created_by_name: actorName,
      })
      .select('*')
      .maybeSingle();
    if (insErr || !inserted) throw insErr || new Error('Insert returned no row');
    await emitMemberEvent(db, {
      venueId, type: 'reward.adjustment_created', memberId, subjectId: inserted.id,
      dedupeKey: `reward.adjustment_created:${inserted.id}`,
      payload: { source, points_delta: pointsDelta, floor_tier: floorTier, floor_expires_at: floorExpiresAt },
    });

    // Recompute live play rewards & record milestone if upgraded.
    try {
      if (typeof db.rpc === 'function') {
        const { error: snapErr } = await db.rpc('commander_refresh_member_earned_snapshot', { p_venue: venueId, p_member: memberId });
        if (snapErr) console.warn('[reward-adjustments] snapshot refresh warning:', snapErr.message || snapErr);
      }
    } catch { /* non-fatal */ }
    const { data: updatedRewards, error: rewErr } = await readMemberPlayRewards(db, venueId, memberId);
    if (rewErr) {
      console.warn('[reward-adjustments] recompute warning:', rewErr.message || rewErr);
    }
    const recentTierUp = updatedRewards
      ? await syncTierAndAlert(db, { venueId, memberId, earned: updatedRewards, member })
      : null;

    const memberFullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
    await recordStaffAction({
      staff: { ...actor, venue_id: venueId },
      req,
      category: 'player',
      action: floorTier ? 'rewards_status_match' : 'rewards_points_adjust',
      targetType: 'member_rewards',
      targetId: memberId,
      targetName: memberFullName,
      changes: {
        points_delta: pointsDelta,
        floor_tier: floorTier,
        floor_expires_at: floorExpiresAt,
        source,
        reason,
      },
      message: floorTier
        ? `Granted ${floorTier} Status Match To ${memberFullName}`
        : `Adjusted Reward Points (${pointsDelta >= 0 ? '+' : ''}${pointsDelta}) For ${memberFullName}`,
      detail: reason,
    });

    return res.status(201).json({
      success: true,
      data: {
        adjustment: inserted,
        rewards: updatedRewards
          ? { ...updatedRewards, ...(recentTierUp ? { recent_tier_up: recentTierUp } : {}) }
          : null,
      },
    });
  } catch (error) {
    reportApiError(error, req);
    return res.status(500).json({ success: false, error: 'Could Not Process Rewards Adjustment' });
  }
}
