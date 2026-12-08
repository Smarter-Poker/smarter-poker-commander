/**
 * Admin API Key Revocation API
 * DELETE /api/commander/admin/api-keys/[id]
 *
 * Wave 5E security hardening:
 *  - Fetches the target key's venue_id first and verifies the caller is authorized
 *    for that exact venue (prevents cross-tenant key revocation!).
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { resolveAdminScope, isVenueAllowedInScope } from '../../../../src/lib/commander/adminAuth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/api-keys/[id]');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function isAuthorizedForVenue(supabase, req, res, staff, venueId) {
  const scope = await resolveAdminScope(req, res, supabase, { staff });
  return scope.ok && isVenueAllowedInScope(scope, venueId);
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const supabase = getSupabase();
    const scope = await resolveAdminScope(req, res, supabase);
    if (!scope.ok) {
      return res.status(scope.status || 401).json({ success: false, error: scope.error });
    }

    const { id, venue_id: queryVenueId } = req.query;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Key ID Required' });
    }

    if (req.method !== 'DELETE') {
      res.setHeader('Allow', 'DELETE');
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const { data: keyRow, error: lookupErr } = await supabase
      .from('commander_api_keys')
      .select('id, venue_id')
      .eq('id', id)
      .maybeSingle();

    if (lookupErr) {
      return res.status(500).json({ success: false, error: 'Failed To Look Up API Key' });
    }
    if (!keyRow) {
      return res.status(404).json({ success: false, error: 'API Key Not Found' });
    }

    if (queryVenueId && String(keyRow.venue_id) !== String(queryVenueId)) {
      return res.status(403).json({ success: false, error: 'Not Authorized For This Venue' });
    }

    const staff = scope.staff;
    const allowed = isVenueAllowedInScope(scope, keyRow.venue_id)
      && await isAuthorizedForVenue(supabase, req, res, staff, keyRow.venue_id);
    if (!allowed) {
      return res.status(403).json({ success: false, error: 'Not Authorized For This Venue' });
    }

    const { error } = await supabase
      .from('commander_api_keys')
      .update({ is_active: false })
      .eq('id', id)
      .eq('venue_id', keyRow.venue_id);

    if (error) {
      return res.status(500).json({ success: false, error: 'Failed To Revoke API Key' });
    }
    return res.status(200).json({ success: true });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
