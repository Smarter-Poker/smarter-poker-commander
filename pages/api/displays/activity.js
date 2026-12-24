/**
 * TV Display Activity Audit Log API
 * GET /api/commander/displays/activity?venue_id=VENUE_ID&limit=25
 *
 * Returns recent TV display management audit actions (removals, bulk removals,
 * renames, unpairs, repairs, clones, replacements) scoped to the staff member's venue.
 *
 * Auth: STAFF (`guardStaff` + `DISPLAY_ROLES` + `denyCrossVenue`)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, DISPLAY_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('displays/activity');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const TV_AUDIT_ACTIONS = new Set([
  'tv_deleted',
  'tv_bulk_deleted',
  'tv_unpaired_keep_settings',
  'tv_hard_repair_requested',
  'tv_settings_cloned',
  'tv_renamed',
  'tv_replaced_on_pair',
  'fleet_pairing_sheet_issued',
]);

export default async function handler(req, res) {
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
    if (denyUnlessRole(res, staff, DISPLAY_ROLES, 'Viewing TV Display Activity')) return;

    const venueId = req.query?.venue_id || (staff && staff !== true ? staff.venue_id : null);
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Displays')) return;

    const rawLimit = Number(req.query?.limit);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.round(rawLimit))) : 25;

    const { data: rows, error } = await getSupabase()
      .from('commander_audit_logs')
      .select('id, action, actor_name, target_type, target_id, target_name, metadata, status, created_at')
      .eq('venue_id', venueId)
      .eq('target_type', 'commander_device')
      .order('created_at', { ascending: false })
      .limit(limit * 2);

    if (error) {
      console.warn('[displays/activity] query error:', error.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Load TV Activity' },
      });
    }

    const filtered = (Array.isArray(rows) ? rows : [])
      .filter((row) => row && (TV_AUDIT_ACTIONS.has(row.action) || String(row.action || '').startsWith('tv_')))
      .slice(0, limit)
      .map((row) => ({
        id: row.id,
        action: row.action,
        actor_name: row.actor_name || 'Staff',
        target_id: row.target_id || '',
        target_name: row.target_name || row.target_id || 'TV Display',
        metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
        status: row.status || 'success',
        created_at: row.created_at,
      }));

    return res.status(200).json({
      success: true,
      data: { activity: filtered },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error /displays/activity]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
