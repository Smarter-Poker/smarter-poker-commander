/**
 * Admin Venue Settings API
 * GET   /api/commander/admin/venues/[id]/settings
 * PATCH /api/commander/admin/venues/[id]/settings
 *
 * Wave 5E security hardening:
 *  - Enforces strict tenant authorization (target venue id must belong to caller's
 *    authorized venues unless caller is a verified Platform Super-Admin).
 *  - Eliminates mass-assignment via explicit ALLOWED_FIELDS allowlist + bounds validation.
 *  - Enforces venue_id: id AFTER allowlisted fields so req.body.venue_id can never override it.
 *  - Blocks non-owner/non-super-admin from modifying security_gate_enabled (403).
 *  - Returns real 500 on GET DB errors instead of swallowing them as empty settings.
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardManager, getUser } from '../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { normalizeSdColors, DESK_COLOR_KEYS } from '../../../../../src/lib/commander/sdPalette';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const ALLOWED_FIELDS = [
  'room_open',
  'default_game_type',
  'default_stakes',
  'max_tables',
  'default_seats_per_table',
  'time_billing_rate',
  'auto_comp_rate',
  'venue_type',
  'bulk_time_packages',
  'club_logo_url',
  'late_reg_levels',
  'default_starting_chips',
  'house_rules',
  'hard_stop_enabled',
  'hard_stop_time',
  'last_hard_stop_date',
  'auto_refresh_interval',
  'show_player_names_on_display',
  'sms_notifications_enabled',
  'push_notifications_enabled',
  'max_waitlist_size',
  'call_timeout_minutes',
  'default_wait_time_per_player',
  'desk_customization',
  'security_gate_enabled',
];

const NUMERIC_BOUNDS = {
  max_tables: { min: 1, max: 250, integer: true },
  default_seats_per_table: { min: 2, max: 12, integer: true },
  time_billing_rate: { min: 0, max: 500, integer: false },
  auto_comp_rate: { min: 0, max: 100, integer: false },
  late_reg_levels: { min: 0, max: 30, integer: true },
  default_starting_chips: { min: 100, max: 10000000, integer: true },
  auto_refresh_interval: { min: 5, max: 300, integer: true },
  max_waitlist_size: { min: 5, max: 500, integer: true },
  call_timeout_minutes: { min: 1, max: 60, integer: true },
  default_wait_time_per_player: { min: 1, max: 120, integer: true },
};

function parseAllowlist(raw) {
  return new Set(
    String(raw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

async function authorizeVenueAccess(supabase, req, res, staff, targetVenueId) {
  const user = await getUser(req, res).catch(() => null);
  const emailAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_EMAILS || process.env.PLATFORM_ADMIN_EMAILS
  );
  const idAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_IDS || process.env.PLATFORM_ADMIN_IDS
  );
  const userId = user?.id || staff.user_id || staff.linked_user_id || null;
  const appMeta = user?.app_metadata || {};

  const isPlatformAdmin = Boolean(
    staff.role === 'admin' ||
      (user?.email && emailAllowlist.has(user.email.toLowerCase())) ||
      (userId && idAllowlist.has(String(userId).toLowerCase())) ||
      appMeta.role === 'super_admin' ||
      appMeta.is_platform_admin === true ||
      appMeta.platform_admin === true
  );

  if (isPlatformAdmin) return { authorized: true, isOwnerOrAdmin: true };

  if (String(staff.venue_id) === String(targetVenueId)) {
    return { authorized: true, isOwnerOrAdmin: staff.role === 'owner' };
  }

  if (userId) {
    const [{ data: staffRow }, { data: subRow }] = await Promise.all([
      supabase
        .from('commander_staff')
        .select('role')
        .eq('venue_id', targetVenueId)
        .or(`user_id.eq.${userId},linked_user_id.eq.${userId}`)
        .in('role', ['owner', 'manager', 'admin'])
        .eq('is_active', true)
        .limit(1)
        .maybeSingle(),
      supabase
        .from('commander_subscriptions')
        .select('id')
        .eq('venue_id', targetVenueId)
        .eq('owner_id', userId)
        .in('status', ['active', 'trialing'])
        .limit(1)
        .maybeSingle(),
    ]);

    if (subRow) return { authorized: true, isOwnerOrAdmin: true };
    if (staffRow) {
      return {
        authorized: true,
        isOwnerOrAdmin: staffRow.role === 'owner' || staffRow.role === 'admin',
      };
    }
  }

  return { authorized: false, isOwnerOrAdmin: false };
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

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    const supabase = getSupabase();
    const { authorized, isOwnerOrAdmin } = await authorizeVenueAccess(supabase, req, res, staff, id);
    if (!authorized) {
      return res.status(403).json({ success: false, error: 'Not Authorized For This Venue' });
    }

    if (req.method === 'GET') {
      const { data, error } = await supabase
        .from('commander_venue_settings')
        .select('*')
        .eq('venue_id', id)
        .maybeSingle();
      if (error) {
        return res.status(500).json({ success: false, error: 'Failed To Load Venue Settings' });
      }
      return res.status(200).json({ success: true, data: { settings: data || {} } });
    }

    if (req.method === 'PATCH') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};

      if (body.security_gate_enabled !== undefined && !isOwnerOrAdmin) {
        return res.status(403).json({
          success: false,
          error: 'Only Venue Owners May Modify Security Gate Settings',
        });
      }

      const filtered = {};
      for (const key of ALLOWED_FIELDS) {
        if (body[key] === undefined) continue;
        if (NUMERIC_BOUNDS[key]) {
          const bounds = NUMERIC_BOUNDS[key];
          const n = Number(body[key]);
          if (!Number.isFinite(n) || n < bounds.min || n > bounds.max) {
            return res.status(400).json({
              success: false,
              error: `${key.replace(/_/g, ' ')} Must Be Between ${bounds.min} And ${bounds.max}`,
            });
          }
          filtered[key] = bounds.integer ? Math.round(n) : n;
        } else {
          filtered[key] = body[key];
        }
      }

      if (filtered.desk_customization && typeof filtered.desk_customization === 'object') {
        filtered.desk_customization = normalizeSdColors(filtered.desk_customization, DESK_COLOR_KEYS);
      }

      // Put venue_id: id AFTER allowlisted fields so req.body can NEVER override the URL param
      const { data, error } = await supabase
        .from('commander_venue_settings')
        .upsert(
          {
            ...filtered,
            venue_id: id,
            updated_at: new Date().toISOString(),
            updated_by: staff.id,
          },
          { onConflict: 'venue_id' }
        )
        .select()
        .maybeSingle();

      if (error) return res.status(500).json({ success: false, error: 'Failed To Update Settings' });
      if (!data) return res.status(500).json({ success: false, error: 'Failed To Update Settings' });
      return res.status(200).json({ success: true, data: { settings: data } });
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
