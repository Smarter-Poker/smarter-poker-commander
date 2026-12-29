// @ts-check
/**
 * Group-Wide BOLO & Self-Exclusion Propagation API (Phase 11 - P11-09)
 * GET /api/compliance/group-bolo-check?venue_id=<id>&member_id=<id>&member_name=<name>
 *
 * Looks up sibling venues via `groupScope` / `poker_venues` and checks active
 * `commander_self_exclusions` and `commander_members` bans/suspensions across
 * the entire venue group.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveAuthorizedGroupVenues } from '../../../src/lib/commander/groupScope';
import { evaluateGroupBoloStatus } from '../../../src/lib/commander/groupBoloSync';
import { withApiSloTiming } from '../../../src/lib/commander/apiSloTracker';

const ALLOWED_ROLES = ['owner', 'manager', 'floor', 'cashier'];

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('compliance/group-bolo-check');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * @param {any} req
 * @param {any} res
 */
async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, ALLOWED_ROLES, 'Group BOLO Check')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Positive venue_id Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Group BOLO Check')) return;

    const memberId = typeof req.query?.member_id === 'string' ? req.query.member_id.trim() : '';
    const memberName = typeof req.query?.member_name === 'string' ? req.query.member_name.trim() : '';

    const sb = getSupabase();
    const venueIdSet = new Set([venueId]);

    try {
      const authorizedVenues = await resolveAuthorizedGroupVenues(sb, staff);
      for (const v of authorizedVenues || []) {
        const vid = Number(v?.venue_id ?? v?.id);
        if (Number.isInteger(vid) && vid > 0) venueIdSet.add(vid);
      }
    } catch {
      // Non-fatal: fall back to poker_venues claimed_by sibling lookup
    }

    const { data: venueRow, error: venueErr } = await sb
      .from('poker_venues')
      .select('id, claimed_by')
      .eq('id', venueId)
      .maybeSingle();
    if (venueErr) {
      console.warn('[api/compliance/group-bolo-check] venue lookup error:', venueErr.message || venueErr);
    }

    if (venueRow?.claimed_by) {
      const { data: siblingRows, error: siblingErr } = await sb
        .from('poker_venues')
        .select('id')
        .eq('claimed_by', venueRow.claimed_by)
        .limit(25);
      if (siblingErr) {
        console.warn('[api/compliance/group-bolo-check] sibling lookup error:', siblingErr.message || siblingErr);
      }
      for (const row of siblingRows || []) {
        const vid = Number(row?.id);
        if (Number.isInteger(vid) && vid > 0) venueIdSet.add(vid);
      }
    }

    const allVenueIds = Array.from(venueIdSet);
    const siblingVenueIds = allVenueIds.filter((id) => id !== venueId);

    const [exclusionsRes, bansRes] = await Promise.all([
      sb
        .from('commander_self_exclusions')
        .select('id, venue_id, member_id, player_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at, created_at')
        .in('venue_id', allVenueIds)
        .is('lifted_at', null)
        .limit(200),
      sb
        .from('commander_members')
        .select('id, venue_id, first_name, last_name, membership_status, membership_active, notes, updated_at')
        .in('venue_id', allVenueIds)
        .in('membership_status', ['banned', 'self_excluded', 'suspended'])
        .limit(200),
    ]);

    if (exclusionsRes.error) {
      throw exclusionsRes.error;
    }
    if (bansRes.error) {
      throw bansRes.error;
    }

    const evaluation = evaluateGroupBoloStatus({
      venueId,
      siblingVenueIds,
      memberId: memberId || null,
      memberName: memberName || null,
      exclusions: exclusionsRes.data || [],
      bans: bansRes.data || [],
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        sibling_venue_ids: siblingVenueIds,
        ...evaluation,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

export default withApiSloTiming('compliance/group-bolo-check', handler);
