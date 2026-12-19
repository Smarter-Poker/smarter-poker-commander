/**
 * Station Check API (2026-12-18)
 * GET  /api/commander/cashier/station-check?venue_id=X   the newest check of each station
 * POST /api/commander/cashier/station-check { venue_id, station, device, results }
 *
 * Kept in commander_activity_log, the room's existing health record. Holds
 * which step worked, never a PIN, a card number or a player.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_ROLES, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { STATION_CHECK_EVENT, failedSteps, latestByStation, readStationCheck } from '../../../src/lib/commander/stationCheck';

const KEEP_DAYS = 90;
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('cashier/station-check'));
  }
  return _supabase;
}
const refuse = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });

// Auth: STAFF - a verified staff session in its own venue; cage roles save a check.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return undefined;
    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    const venueId = Number((req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id);
    if (!Number.isInteger(venueId)) return refuse(res, 400, 'VALIDATION_ERROR', 'Venue ID Required');
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Station Check')) return undefined;
    const db = getSupabase();
    if (req.method === 'GET') {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Station Check')) return undefined;
      const since = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString();
      const { data, error } = await db.from('commander_activity_log').select('metadata, actor_name, created_at')
        .eq('venue_id', venueId).eq('event_type', STATION_CHECK_EVENT).gte('created_at', since)
        .order('created_at', { ascending: false }).limit(200);
      if (error) throw error;
      return res.status(200).json({ success: true, data: { stations: latestByStation(data) } });
    }
    if (req.method !== 'POST') return refuse(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
    if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Station Check')) return undefined;
    const { check, error: invalid } = readStationCheck(req.body);
    if (invalid) return refuse(res, 400, 'VALIDATION_ERROR', invalid);
    const failed = failedSteps(check.results);
    const { error } = await db.from('commander_activity_log').insert({
      venue_id: venueId, event_type: STATION_CHECK_EVENT,
      message: `Station Check: ${check.station}, ${failed.length ? `${failed.length} To Fix` : 'Everything Works'}`,
      detail: failed.join('. ') || check.device,
      actor_id: staff.id || null, actor_name: staff.display_name || 'Staff', metadata: check,
    });
    if (error) throw error;
    return res.status(201).json({ success: true, data: { station: check.station, failed } });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* the answer below still goes out */ }
    console.error('[cashier/station-check]', err?.message || err);
    if (!res.headersSent) return refuse(res, 500, 'SERVER_ERROR', 'The Station Check Was Not Saved. Try Again');
    return undefined;
  }
}
