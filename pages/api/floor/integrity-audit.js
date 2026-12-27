/**
 * 1-Click Mid-Shift & Post-Outage Room Integrity Self-Audit API (P2-17)
 * GET | POST /api/commander/floor/integrity-audit
 *
 * Auth: `guardStaff` + `SUPERVISOR_ROLES` + strict venue scoping.
 * Invokes `.rpc('commander_verify_room_integrity', { p_venue_id })` to verify:
 *   - Unbilled seated cash players (`unbilled_seated_players`)
 *   - Tournament chip conservation drift (`tournament_chip_drift`)
 *   - Open cashier drawer vs ledger drift (`open_drawer_ledger_drift`)
 *   - Open unacknowledged cage/desk duress alerts (`open_duress_alerts_count`)
 *   - Active financial holds (`active_financial_holds_count`)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/integrity-audit');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!['GET', 'POST'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'POST' ? LIMITS.write : LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Room Integrity Self-Audit')) return;

    const requestedVenue = req.method === 'POST' ? req.body?.venue_id : req.query?.venue_id;
    const rawVenueId = requestedVenue !== undefined && requestedVenue !== null && requestedVenue !== ''
      ? requestedVenue
      : staff.venue_id;
    const venueId = Number(rawVenueId);

    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Room Integrity Self-Audit')) return;

    const sb = getSupabase();
    const { data, error } = await sb.rpc('commander_verify_room_integrity', {
      p_venue_id: venueId,
    });

    if (error) {
      console.error('[floor/integrity-audit] RPC error:', error.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Run Room Integrity Self-Audit' },
      });
    }

    const raw = data && typeof data === 'object' ? data : {};
    const unbilled = Array.isArray(raw.unbilled_seated_players) ? raw.unbilled_seated_players : [];
    const chipDrift = Array.isArray(raw.tournament_chip_drift) ? raw.tournament_chip_drift : [];
    const drawerDrift = Array.isArray(raw.open_drawer_ledger_drift) ? raw.open_drawer_ledger_drift : [];
    const openDuress = Number(raw.open_duress_alerts_count) || 0;
    const activeHolds = Number(raw.active_financial_holds_count) || 0;
    const healthy = typeof raw.healthy === 'boolean'
      ? raw.healthy
      : (unbilled.length === 0 && chipDrift.length === 0 && drawerDrift.length === 0 && openDuress === 0);

    const payload = {
      venue_id: venueId,
      healthy,
      unbilled_seated_players: unbilled,
      tournament_chip_drift: chipDrift,
      open_drawer_ledger_drift: drawerDrift,
      open_duress_alerts_count: openDuress,
      active_financial_holds_count: activeHolds,
      checked_at: raw.checked_at || new Date().toISOString(),
    };

    return res.status(200).json({
      success: true,
      data: payload,
      ...payload,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[floor/integrity-audit] unexpected error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Room Integrity Self-Audit Failed' },
      });
    }
  }
}
