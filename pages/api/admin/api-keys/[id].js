/**
 * Admin API Key Revocation API
 * DELETE /api/commander/admin/api-keys/[id]
 *
 * Wave 5E security hardening:
 *  - Fetches the target key's venue_id first and verifies the caller is authorized
 *    for that exact venue (prevents cross-tenant key revocation!).
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardManager, getUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseAllowlist(raw) {
  return new Set(
    String(raw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

async function isAuthorizedForVenue(supabase, req, res, staff, venueId) {
  const user = await getUser(req, res).catch(() => null);
  const emailAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_EMAILS || process.env.PLATFORM_ADMIN_EMAILS
  );
  const idAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_IDS || process.env.PLATFORM_ADMIN_IDS
  );
  const userId = user?.id || staff.user_id || staff.linked_user_id || null;
  const appMeta = user?.app_metadata || {};

  if (
    staff.role === 'admin' ||
    (user?.email && emailAllowlist.has(user.email.toLowerCase())) ||
    (userId && idAllowlist.has(String(userId).toLowerCase())) ||
    appMeta.role === 'super_admin' ||
    appMeta.is_platform_admin === true ||
    appMeta.platform_admin === true
  ) {
    return true;
  }

  if (String(staff.venue_id) === String(venueId)) return true;

  if (userId) {
    const [{ data: staffRow }, { data: subRow }] = await Promise.all([
      supabase
        .from('commander_staff')
        .select('id')
        .eq('venue_id', venueId)
        .or(`user_id.eq.${userId},linked_user_id.eq.${userId}`)
        .in('role', ['owner', 'manager', 'admin'])
        .eq('is_active', true)
        .limit(1)
        .maybeSingle(),
      supabase
        .from('commander_subscriptions')
        .select('id')
        .eq('venue_id', venueId)
        .eq('owner_id', userId)
        .in('status', ['active', 'trialing'])
        .limit(1)
        .maybeSingle(),
    ]);
    if (staffRow || subRow) return true;
  }

  return false;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    const { id, venue_id: queryVenueId } = req.query;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Key ID Required' });
    }

    if (req.method === 'DELETE') {
      const supabase = getSupabase();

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

      const allowed = await isAuthorizedForVenue(supabase, req, res, staff, keyRow.venue_id);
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
    }

    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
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
