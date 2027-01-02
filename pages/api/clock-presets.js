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
// Locking and usage (2026-12-13): server-owned keys inside display_options.
// Scheduled Layouts (2026-12-13): day and time windows stored on each preset.
import { CLOCK_SCHEDULE_MAX_WINDOWS, normalizeClockSchedule } from '../../src/lib/commander/clockPresetSchedule';
import { fetchVenueTimeZone } from '../../src/lib/commander/venueTimeZone';
import {
    CLOCK_PRESET_LOCKED_MESSAGE, isClockPresetLocked, lockedDisplayOptions, mayManageClockPresetLocks,
    nextClockPresetUsage, withServerKeys, withoutServerKeys,
} from '../../src/lib/commander/clockPresetSharing';
import { isClubJaqkProtectedDemoMutation } from '../../src/lib/commander/clubJaqkDemo24x7';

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

              // The venue's time zone lets the editor show which preset the schedule picks now.
              const timeZone = await fetchVenueTimeZone(getSupabase(), resolvedVenueId);
              return res.status(200).json({ success: true, data: data || [], time_zone: timeZone });
          } catch (err) {
              try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
              console.error('[clock-presets] GET error:', err);
              return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Load Clock Presets' } });
          }
      }

      if (req.method === 'POST') {
          try {
              if (!venueId) return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Auth Required' } });

              const { name, theme, display_options: rawOptions, is_default } = req.body || {};
              // Lock and usage are server-owned: never taken from a request body.
              const display_options = withoutServerKeys(rawOptions);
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
                      display_options: {
                          ...DEFAULT_CLOCK_DISPLAY_OPTIONS,
                          ...normalizeClockDisplayOptions(display_options || {}),
                          usage: nextClockPresetUsage({}, 'save'),
                      },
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

              const { name, theme, display_options: rawOptions, is_default, locked, schedule } = req.body || {};
              const display_options = withoutServerKeys(rawOptions);
              // A schedule is a list of windows (or { windows }); null or an empty list clears it.
              const scheduleWindows = schedule === undefined || schedule === null ? [] : Array.isArray(schedule) ? schedule : schedule?.windows;
              if (schedule !== undefined && (!Array.isArray(scheduleWindows) || scheduleWindows.length > CLOCK_SCHEDULE_MAX_WINDOWS
                  || (scheduleWindows.length > 0 && (normalizeClockSchedule(scheduleWindows)?.windows.length || 0) !== scheduleWindows.length))) {
                  return res.status(400).json({ success: false, error: { code: 'VALIDATION', message: 'Each Schedule Window Needs Days, A Start And An End' } });
              }

              if (name !== undefined && !String(name).trim()) {
                  return res.status(400).json({ success: false, error: { code: 'VALIDATION', message: 'Name Is Required' } });
              }
              if (locked !== undefined && typeof locked !== 'boolean') {
                  return res.status(400).json({ success: false, error: { code: 'VALIDATION', message: 'Locked Must Be True Or False' } });
              }

              // Verify target preset exists and belongs to this venue BEFORE clearing
              // is_default on other presets so a 404 can never wipe the venue's default.
              const { data: existingPreset, error: lookupErr } = await getSupabase()
                  .from('commander_clock_presets')
                  .select('id, display_options, updated_at')
                  .eq('id', presetId)
                  .eq('venue_id', venueId)
                  .maybeSingle();

              if (lookupErr) throw lookupErr;
              if (!existingPreset) {
                  return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Clock Preset Not Found' } });
              }

              // 2026-12-13 preset locking. Choosing a locked preset (default) stays
              // open to every supervisor; its content, name, layout and the lock
              // itself belong to owner and manager.
              const changesContent = name !== undefined || theme !== undefined || display_options !== undefined;
              if (locked !== undefined && !mayManageClockPresetLocks(staff)) {
                  return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Locking Presets Is Not Available For Your Role' } });
              }
              if (changesContent && isClockPresetLocked(existingPreset) && !mayManageClockPresetLocks(staff)) {
                  return res.status(403).json({ success: false, error: { code: 'PRESET_LOCKED', message: CLOCK_PRESET_LOCKED_MESSAGE } });
              }

              const stored = existingPreset.display_options && typeof existingPreset.display_options === 'object' ? existingPreset.display_options : {};
              const updates = { updated_at: new Date().toISOString() };
              if (name !== undefined) updates.name = String(name).trim();
              // #SMARTERDESIGN: presets are stored in approved colours only.
              if (theme !== undefined) updates.theme = normalizeSdColors(theme, CLOCK_THEME_KEYS);
              let nextOptions = null;
              if (display_options !== undefined) {
                  nextOptions = withServerKeys(normalizeClockDisplayOptions(display_options), stored);
              }
              if (changesContent) {
                  nextOptions = nextOptions || { ...stored };
                  nextOptions.usage = nextClockPresetUsage(stored, 'save', updates.updated_at);
              }
              // Choosing when a preset runs is like choosing the default: open to
              // every supervisor, even on a locked preset, and not a content save.
              if (schedule !== undefined) {
                  const clean = normalizeClockSchedule(scheduleWindows);
                  nextOptions = { ...(nextOptions || stored) };
                  if (clean) nextOptions.schedule = clean; else delete nextOptions.schedule;
              }
              if (locked !== undefined) {
                  nextOptions = lockedDisplayOptions(nextOptions || stored, locked, String(staff.role || '').toLowerCase(), updates.updated_at);
              }
              if (nextOptions) updates.display_options = nextOptions;
              if (is_default !== undefined) updates.is_default = Boolean(is_default);

              // Write only over the version that was checked: a lock, save or
              // delete in between makes this a conflict instead of undoing it.
              let write = getSupabase()
                  .from('commander_clock_presets')
                  .update(updates)
                  .eq('id', presetId)
                  .eq('venue_id', venueId);
              write = existingPreset.updated_at ? write.eq('updated_at', existingPreset.updated_at) : write.is('updated_at', null);
              const { data, error } = await write.select().maybeSingle();

              if (error) throw error;
              if (!data) {
                  return res.status(409).json({ success: false, error: { code: 'CONFLICT', message: 'This Preset Changed. Reload And Try Again' } });
              }
              // Unset the room's other default only once this one is written.
              if (is_default) {
                  const { error: clearErr } = await getSupabase()
                      .from('commander_clock_presets')
                      .update({ is_default: false })
                      .eq('venue_id', venueId)
                      .eq('is_default', true)
                      .neq('id', presetId);
                  if (clearErr) throw clearErr;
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
              if (isClubJaqkProtectedDemoMutation(req, staff, venueId)) {
                  return res.status(403).json({
                      success: false,
                      code: 'DEMO_PROTECTED',
                      demo_protected: true,
                      error: {
                          code: 'DEMO_PROTECTED',
                          message: 'Sample Wall-Clock Presets Cannot Be Deleted In Shared 24/7 Demo Mode.',
                      },
                  });
              }

              const presetId = req.query.id || req.body?.id;
              if (!presetId) return res.status(400).json({ success: false, error: { code: 'VALIDATION', message: 'Preset ID Required' } });

              const { data: target, error: targetErr } = await getSupabase()
                  .from('commander_clock_presets')
                  .select('id, display_options')
                  .eq('id', presetId)
                  .eq('venue_id', venueId)
                  .maybeSingle();
              if (targetErr) throw targetErr;
              if (!target) {
                  return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Clock Preset Not Found' } });
              }
              if (isClockPresetLocked(target) && !mayManageClockPresetLocks(staff)) {
                  return res.status(403).json({ success: false, error: { code: 'PRESET_LOCKED', message: CLOCK_PRESET_LOCKED_MESSAGE } });
              }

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
