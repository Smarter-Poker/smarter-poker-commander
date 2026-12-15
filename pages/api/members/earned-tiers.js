/**
 * Earned-tier badges, one request per screen refresh (Phase 4, 2026-12-14)
 *
 * GET /api/commander/members/earned-tiers?venue_id=N&member_ids=a,b&user_ids=c,d
 *   -> { enabled, by_member: { id: { tier, label, color, sister? } }, by_user: {...} }
 *
 * Up to 120 ids of each kind. Only members of the caller's own room are read;
 * an id from another room is simply absent from the answer. When the room's
 * rewards program is off the answer is { enabled: false } and the screens show
 * no badge. Staff who can see the waitlist or the cashier member card only.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, WAITLIST_ROLES, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveEarnedTierBadges } from '../../../src/lib/commander/earnedTierBadges';

const VENUE = /^[1-9]\d{0,15}$/;
const BADGE_ROLES = [...new Set([...WAITLIST_ROLES, ...CASHIER_VIEW_ROLES])];

let _supabase = null;
function db() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('members/earned-tiers'));
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, LIMITS.read)) return;
  try {
    const staff = await guardStaff(req, res);
    if (!staff) return;
    const rawVenue = String(req.query?.venue_id ?? staff.venue_id ?? '');
    if (!VENUE.test(rawVenue)) return res.status(400).json({ success: false, error: 'A Valid Venue ID Is Required' });
    const venueId = Number(rawVenue);
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;
    if (denyUnlessRole(res, staff, BADGE_ROLES, 'Member Tiers')) return;
    const data = await resolveEarnedTierBadges(db(), venueId, {
      memberIds: req.query?.member_ids,
      userIds: req.query?.user_ids,
    });
    return sendOk(res, data);
  } catch (err) {
    reportApiError(err, req);
    return res.status(500).json({ success: false, error: 'Member Tiers Unavailable' });
  }
}

function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
