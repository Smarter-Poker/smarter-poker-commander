/**
 * Sync Missing Dealers From Staff Roster API
 * GET  /api/commander/dealers/sync-from-staff - List active dealer/dualrate staff missing from commander_dealers
 * POST /api/commander/dealers/sync-from-staff - Backfill all missing active dealer/dualrate staff into commander_dealers
 *
 * Auth: guardStaff + SUPERVISOR_ROLES + denyCrossVenue + write rate limit.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  findUnsyncedDealerStaff,
  ensureStaffDealerRosterEntry,
} from '../../../src/lib/commander/dealerRosterSync';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/sync-from-staff');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Sync Dealer Roster')) return;

    const requestedVenueId = req.method === 'POST' ? req.body?.venue_id : req.query?.venue_id;
    const venueId = requestedVenueId !== undefined && requestedVenueId !== null && requestedVenueId !== ''
      ? requestedVenueId
      : staff.venue_id;
    if (denyCrossVenue(res, { venue_id: staff.venue_id }, { venue_id: venueId }, 'Dealer Roster')) return;

    const sb = getSupabase();
    const [staffRes, dealersRes] = await Promise.all([
      sb
        .from('commander_staff')
        .select('id, venue_id, user_id, linked_user_id, display_name, role, is_active, qr_code')
        .eq('venue_id', venueId)
        .eq('is_active', true)
        .limit(500),
      sb
        .from('commander_dealers')
        .select('id, employee_id, user_id, name, is_active')
        .eq('venue_id', venueId)
        .limit(500),
    ]);
    if (staffRes.error) throw staffRes.error;
    if (dealersRes.error) throw dealersRes.error;

    const staffRows = Array.isArray(staffRes.data) ? staffRes.data : [];
    const dealerRows = Array.isArray(dealersRes.data) ? dealersRes.data : [];
    const missing = findUnsyncedDealerStaff(staffRows, dealerRows);

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        data: {
          missing_count: missing.length,
          missing_staff: missing,
        },
      });
    }

    const missingIds = new Set(missing.map((m) => String(m.id)));
    const toSync = staffRows.filter((s) => missingIds.has(String(s.id)));
    const synced = [];
    const failed = [];
    for (const s of toSync) {
      const outcome = await ensureStaffDealerRosterEntry(sb, s);
      if (outcome.synced) {
        synced.push({ staff_id: s.id, display_name: s.display_name, dealer_id: outcome.dealer_id, action: outcome.action });
      } else {
        failed.push({ staff_id: s.id, display_name: s.display_name, error: outcome.error || outcome.action });
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        synced_count: synced.length,
        failed_count: failed.length,
        synced,
        failed,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[dealers/sync-from-staff] error:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
