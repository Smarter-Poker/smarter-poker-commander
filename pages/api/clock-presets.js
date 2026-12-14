/**
 * Clock Presets CRUD API
 * GET    /api/commander/clock-presets         - List all presets for venue
 * POST   /api/commander/clock-presets         - Create preset
 * PUT    /api/commander/clock-presets?id=UUID  - Update preset
 * DELETE /api/commander/clock-presets?id=UUID  - Delete preset
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { guardStaffOrTvRead } from '../../src/lib/commander/deviceCredential';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { normalizeSdColors, CLOCK_THEME_KEYS } from '../../src/lib/commander/sdPalette';
// Colours and the clock layout are validated together on every write.
import { normalizeClockDisplayOptions } from '../../src/lib/commander/clockLayout';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { DEFAULT_CLOCK_THEME, DEFAULT_CLOCK_DISPLAY_OPTIONS } from '../../src/lib/commander/clockDisplayDefaults';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('clock-presets');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF_WRITE - requires manager or owner role
export default async function handler(req, res) {
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      // 2026-12-10 (CMD-J): reads had no rate limit.
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

      // 2026-08-20 audit fix: was guardWriteStaff, which returns `true` for GET
      // without verifying anything. The GET then resolved its venue by
      // JSON.parse'ing the UNSIGNED x-staff-session header, so any caller could
      // read a chosen venue's clock presets - and with no header at all the
      // query ran unfiltered and returned presets across ALL venues.
      // Paired room TVs (clock-display) read presets with signed x-device-credential;
      // mutations strictly require a verified supervisor staff session.
      const staff = req.method === 'GET'
        ? await guardStaffOrTvRead(req, res, getSupabase)
        : await guardStaff(req, res);
      if (!staff) return;
      res.setHeader('Cache-Control', 'private, no-store');
      // 2026-12-10 (security leftovers): any staff session (dealer, cashier,
      // security) could create, rewrite or delete the room's clock presets.
      // Clock Setup is open to owner, manager, admin, dual rate and floor
      // (roleAccess.js); writes follow the screen. Reads stay open: the
      // tournament clock TV and settings read the presets.
      if (req.method !== 'GET' && denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Clock Presets')) return;
      const nameInput = req.body && typeof req.body === 'object' ? req.body.name : undefined;
      if (req.method !== 'GET' && req.method !== 'DELETE' && nameInput !== undefined && nameInput !== null
          && (typeof nameInput !== 'string' || nameInput.trim().length > 80)) {
          return res.status(400).json({ success: false, error: { code: 'VALIDATION', message: 'Preset Name Must Be At Most 80 Characters' } });
      }

      const venueId = staff.venue_id ?? null;
      const resolvedVenueId = venueId;

      if (req.method === 'GET') {
          try {
              if (!resolvedVenueId) {
                  return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Auth Required' } });
              }
              const { data, error } = await getSupabase()
                  .from('commander_clock_presets')
                  .select('*')
                  .eq('venue_id', resolvedVenueId)
                  .order('is_default', { ascending: false })
                  .order('created_at', { ascending: false })
                  .limit(50);

              if (error) throw error;

              return res.status(200).json({ success: true, data: data || [] });
          } catch (err) {
              try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
              console.error('[clock-presets] GET error:', err);
              return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Load Clock Presets' } });
          }
      }

      if (req.method === 'POST') {
          try {
              if (!venueId) return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Auth Required' } });

              const { name, theme, display_options, is_default } = req.body || {};
              if (!name || !String(name).trim()) return res.status(400).json({ success: false, error: { code: 'VALIDATION', message: 'Name Is Required' } });

              // If setting as default, unset other defaults for this venue
              if (is_default) {
                  const { error: clearErr } = await getSupabase()
                      .from('commander_clock_presets')
                      .update({ is_default: false })
                      .eq('venue_id', venueId)
                      .eq('is_default', true);
                  if (clearErr) throw clearErr;
              }

              const { data, error } = await getSupabase()
                  .from('commander_clock_presets')
                  .insert({
                      venue_id: venueId,
                      name: String(name).trim(),
                      theme: { ...DEFAULT_CLOCK_THEME, ...normalizeSdColors(theme || {}, CLOCK_THEME_KEYS) },
                      display_options: { ...DEFAULT_CLOCK_DISPLAY_OPTIONS, ...normalizeClockDisplayOptions(display_options || {}) },
                      is_default: Boolean(is_default),
                  })
                  .select()
                  .maybeSingle();

              if (error) throw error;
              return res.status(201).json({ success: true, data });
          } catch (err) {
              try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
              console.error('[clock-presets] POST error:', err);
              return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Save Clock Preset' } });
          }
      }

      if (req.method === 'PUT') {
          try {
              if (!venueId) return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Auth Required' } });

              const presetId = req.query.id || req.body?.id;
              if (!presetId) return res.status(400).json({ success: false, error: { code: 'VALIDATION', message: 'Preset ID Required' } });

              const { name, theme, display_options, is_default } = req.body || {};

              if (name !== undefined && !String(name).trim()) {
                  return res.status(400).json({ success: false, error: { code: 'VALIDATION', message: 'Name Is Required' } });
              }

              // Verify target preset exists and belongs to this venue BEFORE clearing
              // is_default on other presets so a 404 can never wipe the venue's default.
              const { data: existingPreset, error: lookupErr } = await getSupabase()
                  .from('commander_clock_presets')
                  .select('id')
                  .eq('id', presetId)
                  .eq('venue_id', venueId)
                  .maybeSingle();

              if (lookupErr) throw lookupErr;
              if (!existingPreset) {
                  return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Clock Preset Not Found' } });
              }

              // If setting as default, unset other defaults for this venue
              if (is_default) {
                  const { error: clearErr } = await getSupabase()
                      .from('commander_clock_presets')
                      .update({ is_default: false })
                      .eq('venue_id', venueId)
                      .eq('is_default', true)
                      .neq('id', presetId);
                  if (clearErr) throw clearErr;
              }

              const updates = { updated_at: new Date().toISOString() };
              if (name !== undefined) updates.name = String(name).trim();
              // #SMARTERDESIGN: presets are stored in approved colours only.
              if (theme !== undefined) updates.theme = normalizeSdColors(theme, CLOCK_THEME_KEYS);
              if (display_options !== undefined) updates.display_options = normalizeClockDisplayOptions(display_options);
              if (is_default !== undefined) updates.is_default = Boolean(is_default);

              const { data, error } = await getSupabase()
                  .from('commander_clock_presets')
                  .update(updates)
                  .eq('id', presetId)
                  .eq('venue_id', venueId)
                  .select()
                  .maybeSingle();

              if (error) throw error;
              if (!data) {
                  return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Clock Preset Not Found' } });
              }
              return res.status(200).json({ success: true, data });
          } catch (err) {
              try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
              console.error('[clock-presets] PUT error:', err);
              return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Update Clock Preset' } });
          }
      }

      if (req.method === 'DELETE') {
          try {
              if (!venueId) return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Auth Required' } });

              const presetId = req.query.id || req.body?.id;
              if (!presetId) return res.status(400).json({ success: false, error: { code: 'VALIDATION', message: 'Preset ID Required' } });

              const { data, error } = await getSupabase()
                  .from('commander_clock_presets')
                  .delete()
                  .eq('id', presetId)
                  .eq('venue_id', venueId)
                  .select('id')
                  .maybeSingle();

              if (error) throw error;
              if (!data) {
                  return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Clock Preset Not Found' } });
              }
              return res.status(200).json({ success: true, data: { deleted_id: presetId } });
          } catch (err) {
              try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
              console.error('[clock-presets] DELETE error:', err);
              return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Delete Clock Preset' } });
          }
      }

      res.setHeader('Allow', ['GET', 'POST', 'PUT', 'DELETE']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
