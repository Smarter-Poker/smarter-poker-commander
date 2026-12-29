// @ts-check
/**
 * Check Every Badge - GET /api/commander/staff/badge-check
 *
 * Read-only: would every active employee's staff badge and club card scan in
 * at a table right now, and if not, why and what fixes it. Never returns a
 * badge code.
 *
 * Auth: guardStaff + SUPERVISOR_ROLES, always the caller's own room.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { SUPERVISOR_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { checkEveryBadge } from '../../../src/lib/commander/badgeCheck';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('staff/badge-check'));
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return undefined;

    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Checking Staff Badges')) return undefined;
    const venueId = req.query?.venue_id || staff.venue_id;
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Staff Badges')) return undefined;

    const data = await checkEveryBadge(getSupabase(), venueId);
    return res.status(200).json({ success: true, data });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[staff/badge-check] error:', err?.message || err);
    if (res.headersSent) return undefined;
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Could Not Check The Badges. Please Try Again.' } });
  }
}
