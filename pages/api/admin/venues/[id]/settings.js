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
import { verifyManagerSession } from '../../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { resolveAdminScope, isVenueAllowedInScope } from '../../../../../src/lib/commander/adminAuth';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { cleanAdminSettingsFields } from '../../../../../src/lib/commander/adminSettingsFields';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { normalizeSdColors, DESK_COLOR_KEYS } from '../../../../../src/lib/commander/sdPalette';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { setDeskKey } from '../../../../../src/lib/commander/deskCustomizationWrite';
import { clearVenueSettingsCache } from '../../../../../src/lib/commander/venueSettingsCache';
import { clearVenueRolloverCache } from '../../../../../src/lib/commander/venueTimeZone';
import { restrictSettingsRoomOpening } from '../../../../../src/lib/commander/roomOpening';
import {
  HARD_STOP_CHARITY_ONLY_ERROR,
  maskHardStopFields,
  resolveVenueHardStopEligibility,
} from '../../../../../src/lib/commander/hardStopAccess';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/venues/[id]/settings');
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

function authorizeVenueAccess(scope, targetVenueId) {
  if (!isVenueAllowedInScope(scope, targetVenueId)) {
    return { authorized: false, isOwnerOrAdmin: false };
  }
  const venueRole = scope.roleByVenue?.[String(targetVenueId)] || scope.staff?.role;
  return {
    authorized: true,
    isOwnerOrAdmin: scope.isSuperAdmin || venueRole === 'owner' || venueRole === 'admin',
  };
}

function redactVenueSettingsRow(row) {
  if (!row || typeof row !== 'object') return {};
  const out = { ...row };
  if (out.desk_customization && typeof out.desk_customization === 'object') {
    const desk = { ...out.desk_customization };
    if (desk.tc_config && typeof desk.tc_config === 'object') {
      const tc = { ...desk.tc_config };
      const hasPin = Boolean(tc.kiosk_exit_pin);
      delete tc.kiosk_exit_pin;
      desk.tc_config = tc;
      out.has_kiosk_exit_pin = hasPin;
    }
    out.desk_customization = desk;
  }
  return out;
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
    const { id } = req.query;
    let staff = null;
    let isOwnerOrAdmin = false;

    const scope = await resolveAdminScope(req, res, supabase);
    if (scope.ok) {
      staff = scope.staff;
      if (!id) {
        return res.status(400).json({ success: false, error: 'Venue ID Required' });
      }
      const access = authorizeVenueAccess(scope, id);
      if (!access.authorized) {
        return res.status(403).json({ success: false, error: 'Not Authorized For This Venue' });
      }
      isOwnerOrAdmin = access.isOwnerOrAdmin;
    } else {
      const mgrVerified = await verifyManagerSession(req);
      if (mgrVerified.error || !mgrVerified.staff) {
        return res.status(mgrVerified.error?.status || scope.status || 401).json({
          success: false,
          error: mgrVerified.error || scope.error,
        });
      }
      if (mgrVerified.staff.override === true) {
        return res.status(403).json({
          success: false,
          error: { code: 'OVERRIDE_NOT_PERMITTED', message: 'Temporary Override Sessions Cannot Access Admin Endpoints' },
        });
      }
      if (!id) {
        return res.status(400).json({ success: false, error: 'Venue ID Required' });
      }
      if (denyCrossVenue(res, mgrVerified.staff, { venue_id: id }, 'Venue Settings')) {
        return;
      }
      staff = mgrVerified.staff;
      const mgrRole = String(mgrVerified.staff.role || '').toLowerCase();
      isOwnerOrAdmin = mgrRole === 'owner' || mgrRole === 'admin';
    }

    if (!['GET', 'PATCH'].includes(req.method)) {
      res.setHeader('Allow', 'GET, PATCH');
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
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
      const { allowed: hardStopAllowed } = await resolveVenueHardStopEligibility(supabase, id);
      const redacted = redactVenueSettingsRow(data);
      const settingsOut = hardStopAllowed ? redacted : maskHardStopFields(redacted);
      return res.status(200).json({
        success: true,
        data: { settings: { ...settingsOut, hard_stop_available: hardStopAllowed } },
      });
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

      // Route audit 2026-12-10 (CMD-G): the price list, logo address, house
      // rules, hard stop time and venue type were stored exactly as sent.
      const cleaned = cleanAdminSettingsFields(filtered);
      if (cleaned.error) {
        return res.status(400).json({ success: false, error: cleaned.error });
      }
      Object.assign(filtered, cleaned.fields);

      const { allowed: hardStopAllowed } = await resolveVenueHardStopEligibility(supabase, id);
      if (!hardStopAllowed) {
        if (filtered.hard_stop_enabled === true) {
          return res.status(403).json({
            success: false,
            error: HARD_STOP_CHARITY_ONLY_ERROR,
          });
        }
        delete filtered.hard_stop_enabled;
        delete filtered.hard_stop_time;
        delete filtered.last_hard_stop_date;
      }

      if (filtered.room_open !== undefined) {
        const { data: existing, error: readError } = await supabase
          .from('commander_venue_settings').select('room_open').eq('venue_id', id).maybeSingle();
        if (readError) return res.status(500).json({ success: false, error: 'Failed To Load Existing Settings' });
        const roomRefusal = restrictSettingsRoomOpening(filtered, existing);
        if (roomRefusal) return res.status(roomRefusal.status).json(roomRefusal.body);
      }

      // 2026-12-10 route audit. This block used to merge the request's
      // `desk_customization.tc_config` and `.tax_payer` over the stored ones,
      // and saved a non-object `desk_customization` as it came. tc_config is
      // where the room keeps its vault state, chip fills, drop
      // reconciliations, player markers, the kiosk exit PIN and the dual
      // custody thresholds, each written by its own route with its own
      // checks, so any manager session could rewrite all of it here in one
      // request, or erase it by sending a string. The main settings route
      // (PUT /api/settings) never takes those two keys from the request; this
      // one now follows the same rule. The Admin screen sends neither.
      if (filtered.desk_customization !== undefined) {
        const incomingRaw = filtered.desk_customization;
        if (!incomingRaw || typeof incomingRaw !== 'object' || Array.isArray(incomingRaw)) {
          return res.status(400).json({ success: false, error: 'Desk Customization Must Be An Object' });
        }
        const { tc_config: _omitTc, tax_payer: _omitTax, ...incomingDesk } =
          normalizeSdColors(incomingRaw, DESK_COLOR_KEYS);

        // 2026-12-10 (lane CMD-RPC): each top-level key is set on its own under
        // the row lock (fn_commander_desk_patch); the stored value is never
        // written back whole, so a chip fill or marker saved at the same moment
        // is kept, and tc_config and tax_payer are not touched at all.
        for (const [key, value] of Object.entries(incomingDesk)) {
          if (!key) continue;
          const saved = await setDeskKey(supabase, { venueId: id, path: [key], value, updatedBy: staff.id });
          if (saved.error) return res.status(500).json({ success: false, error: 'Failed To Update Settings' });
        }
        delete filtered.desk_customization;
      }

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
      clearVenueSettingsCache(id);
      clearVenueRolloverCache(id);
      const redacted = redactVenueSettingsRow(data);
      const settingsOut = hardStopAllowed ? redacted : maskHardStopFields(redacted);
      return res.status(200).json({
        success: true,
        data: { settings: { ...settingsOut, hard_stop_available: hardStopAllowed } },
      });
    }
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
