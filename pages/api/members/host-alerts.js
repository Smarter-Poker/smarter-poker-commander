/**
 * Host Alerts API (Phase 4, 2026-12-14)
 *
 * GET  /api/commander/members/host-alerts?venue_id=N
 *      Today's (business day) open VIP arrival and tier-up alerts.
 * POST /api/commander/members/host-alerts  { venue_id, id }
 *      Acknowledge one alert (it leaves every screen in the room).
 *
 * Floor, Brush and Host staff (WAITLIST_ROLES: owner, manager, admin, dualrate,
 * floor, brush) only, in their own room. Alerts are raised by the front desk
 * check-in and by tier milestones (src/lib/commander/hostAlerts.js).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, WAITLIST_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { listOpenHostAlerts } from '../../../src/lib/commander/hostAlerts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VENUE = /^[1-9]\d{0,15}$/;

let _supabase = null;
function db() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('members/host-alerts'));
  }
  return _supabase;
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
    const rawVenue = String((req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) ?? staff.venue_id ?? '');
    if (!VENUE.test(rawVenue)) return res.status(400).json({ success: false, error: 'A Valid Venue ID Is Required' });
    const venueId = Number(rawVenue);
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;
    if (denyUnlessRole(res, staff, WAITLIST_ROLES, 'Host Alerts')) return;

    if (req.method === 'GET') {
      return sendOk(res, await listOpenHostAlerts(db(), venueId));
    }

    const id = req.body?.id;
    if (typeof id !== 'string' || !UUID.test(id)) {
      return res.status(400).json({ success: false, error: 'A Valid Alert ID Is Required' });
    }
    const { data, error } = await db().from('commander_host_alerts')
      .update({ acknowledged_at: new Date().toISOString(), acknowledged_by: UUID.test(String(staff.id || '')) ? staff.id : null })
      .eq('id', id)
      .eq('venue_id', venueId)
      .is('acknowledged_at', null)
      .select('id');
    if (error) throw error;
    return sendOk(res, { acknowledged: Array.isArray(data) && data.length > 0, id });
  } catch (err) {
    reportApiError(err, req);
    return res.status(500).json({ success: false, error: 'Host Alerts Unavailable' });
  }
}

function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
