/**
 * Member Event Stream API (2026-12-14, Phase 5)
 *
 * GET /api/commander/memberships/events?venue_id&after=<seq>[&types=a,b][&member_id][&limit=1..200]
 *   The venue's member events after sequence number `after`, oldest first:
 *   member.tier_upgraded, membership.renewed, membership.expired,
 *   membership.held, reward.adjustment_created, reward.redeemed.
 *   `next_after` is the cursor for the next call and `topic` is the Realtime
 *   broadcast topic that announces new sequence numbers, so a surface
 *   subscribes to the topic and reads here only when told something changed.
 *
 * Auth: STAFF (guardStaff + denyCrossVenue), roles that can already see
 * member rewards (CASHIER_VIEW_ROLES). Read only; the rows are written by the
 * routes that perform the actions (src/lib/commander/memberEvents.js).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { parseEventQuery, readMemberEvents } from '../../../src/lib/commander/memberEvents';

let _supabase = null;
function db() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('memberships/events'));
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
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Member Events')) return;
    const venueId = Number(req.query?.venue_id || staff.venue_id);
    if (!Number.isSafeInteger(venueId) || venueId <= 0) return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Member Events')) return;
    const parsed = parseEventQuery(req.query || {});
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const page = await readMemberEvents(db(), venueId, parsed);
    return sendOk(res, page);
  } catch (error) {
    reportApiError(error, req);
    return res.status(500).json({ success: false, error: 'Member Events Unavailable' });
  }
}

// Success responses go through one place, kept apart from the refusals above.
function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
