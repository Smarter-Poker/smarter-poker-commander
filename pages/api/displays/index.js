/**
 * Table Display Management API
 * GET /api/commander/displays - List displays for venue
 * POST /api/commander/displays - Register new display
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyUnlessRole, DISPLAY_ROLES } from '../../../src/lib/commander/roleGuard';
import { cleanDeviceType, cleanDisplayMode, cleanRotationScreens, cleanDeviceName } from '../../../src/lib/commander/displayRegistration';
import {
  TV_ROTATIONS,
  TV_TEXT_SCALE_PCTS,
  normalizeOverscanPct,
  normalizeTvRotation,
  normalizeTvTextScale,
} from '../../../src/lib/commander/tvViewportFit';
import { isInternalPairingRow } from '../../../src/lib/commander/tvPairing';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('displays/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // Auth guard: require staff auth
    const _staff = await guardStaff(req, res);
    if (!_staff) return;

    if (req.method === 'GET') {
      return handleGet(req, res, _staff);
    } else if (req.method === 'POST') {
      return handlePost(req, res, _staff);
    }

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, staff) {
  const requestedVenueId = req.query.venue_id;
  const staffVenueId = staff && staff !== true ? staff.venue_id : null;
  const venue_id = requestedVenueId || staffVenueId;

  if (!venue_id) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_VENUE', message: 'Venue ID Is Required' }
    });
  }

  if (denyCrossVenue(res, staff, { venue_id }, 'Displays')) return;

  try {
    const { data: displays, error } = await getSupabase()
      .from('commander_table_displays')
      .select(`
        *,
        assigned_event:commander_tournaments!commander_table_displays_clock_tournament_id_fkey(name),
        reported_event:commander_tournaments!commander_table_displays_reported_tournament_id_fkey(name),
        commander_tables (
          id,
          table_number,
          table_name
        )
      `)
      .eq('venue_id', venue_id)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) throw error;

    const TWO_MINUTES = 2 * 60 * 1000;
    const enriched = (displays || [])
      .filter((d) => !isInternalPairingRow(d))
      .map(d => ({
        ...d,
        is_online: Boolean(
          d.is_online && d.last_heartbeat && (Date.now() - new Date(d.last_heartbeat).getTime()) < TWO_MINUTES
        )
      }));

    return res.status(200).json({
      success: true,
      data: { displays: enriched }
    });
  } catch (error) {
    console.warn('Get displays error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Displays' }
    });
  }
}

async function handlePost(req, res, staff) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const {
    venue_id: requestedVenueId,
    table_id = null,
    device_id,
    device_name,
    device_type = 'tv',
    display_mode = 'rotation',
    rotation_screens = ['waitlist', 'high_hand', 'promotions'],
    rotation_interval = 30,
    clock_tournament_id,
    rotation_deg,
    overscan_pct,
    text_scale,
  } = body;

  const staffVenueId = staff && staff !== true ? staff.venue_id : null;
  const venue_id = requestedVenueId || staffVenueId;
  const cleanDeviceId = typeof device_id === 'string' ? device_id.trim().slice(0, 128) : '';

  if (!venue_id || !cleanDeviceId) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Venue ID And Device ID Are Required' }
    });
  }
  if (isInternalPairingRow({ device_id: cleanDeviceId })) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Reserved Device ID' }
    });
  }

  if (denyCrossVenue(res, staff, { venue_id }, 'Display')) return;

  // Route audit 2026-12-10 (CMD-G): pairing a TV is a Displays page action.
  // Any staff session could register one, with any device type and mode.
  if (denyUnlessRole(res, staff, DISPLAY_ROLES, 'Pairing A Display')) return;
  const safeDeviceType = cleanDeviceType(device_type);
  const safeDisplayMode = cleanDisplayMode(display_mode);
  if (!safeDeviceType || !safeDisplayMode) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: !safeDeviceType ? 'Unknown Device Type' : 'Unknown Display Mode' }
    });
  }
  const safeDeviceName = cleanDeviceName(device_name, `Display ${cleanDeviceId.slice(-4)}`);

  const safeInterval = Math.min(300, Math.max(5, Number(rotation_interval) || 30));
  const safeScreens = cleanRotationScreens(rotation_screens) || ['waitlist', 'high_hand', 'promotions'];

  let safeRotationDeg = undefined;
  if (rotation_deg !== undefined && rotation_deg !== null && rotation_deg !== '') {
    const rot = Number(rotation_deg);
    if (!TV_ROTATIONS.includes(rot)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Rotation Must Be 0, 90, Or 270 Degrees' }
      });
    }
    safeRotationDeg = normalizeTvRotation(rot);
  }
  const safeOverscanPct = overscan_pct !== undefined && overscan_pct !== null && overscan_pct !== ''
    ? normalizeOverscanPct(overscan_pct)
    : undefined;
  let safeTextScale = undefined;
  if (text_scale !== undefined && text_scale !== null && text_scale !== '') {
    const sc = Number(text_scale);
    if (!TV_TEXT_SCALE_PCTS.includes(sc)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Text Scale Must Be 100, 112, Or 125 Percent' }
      });
    }
    safeTextScale = normalizeTvTextScale(sc);
  }

  try {
    // Validate table_id belongs to this venue when supplied
    if (table_id !== null && table_id !== undefined && table_id !== '') {
      const { data: tableRow, error: tableErr } = await getSupabase()
        .from('commander_tables')
        .select('id, venue_id')
        .eq('id', table_id)
        .maybeSingle();

      if (tableErr) throw tableErr;
      if (!tableRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Table Not Found' }
        });
      }
      if (denyCrossVenue(res, staff, tableRow, 'Table')) return;
    }

    // Validate optional clock_tournament_id belongs to this venue when supplied
    let validatedTournamentId = undefined;
    if (clock_tournament_id !== undefined) {
      if (clock_tournament_id === null || clock_tournament_id === '') {
        validatedTournamentId = null;
      } else if (typeof clock_tournament_id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(clock_tournament_id.trim())) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Tournament' }
        });
      } else {
        const tid = clock_tournament_id.trim();
        const { data: ev, error: evErr } = await getSupabase()
          .from('commander_tournaments')
          .select('id')
          .eq('id', tid)
          .eq('venue_id', venue_id)
          .maybeSingle();
        if (evErr) throw evErr;
        if (!ev) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Unavailable In This Venue' }
          });
        }
        validatedTournamentId = tid;
      }
    }

    // Check if device already registered
    const { data: existing, error: existingErr } = await getSupabase()
      .from('commander_table_displays')
      .select('id, venue_id, config')
      .eq('device_id', cleanDeviceId)
      .maybeSingle();

    if (existingErr) throw existingErr;

    if (existing) {
      if (denyCrossVenue(res, staff, existing, 'Display')) return;

      const hasConfigPatch = safeRotationDeg !== undefined || safeOverscanPct !== undefined || safeTextScale !== undefined;
      const mergedConfig = hasConfigPatch
        ? {
            ...(existing.config && typeof existing.config === 'object' && !Array.isArray(existing.config) ? existing.config : {}),
            ...(safeRotationDeg !== undefined ? {
              rotation_deg: safeRotationDeg,
              ...(safeRotationDeg === 90 || safeRotationDeg === 270 ? { orientation: 'portrait' } : {}),
            } : {}),
            ...(safeOverscanPct !== undefined ? { overscan_pct: safeOverscanPct } : {}),
            ...(safeTextScale !== undefined ? { text_scale: safeTextScale } : {}),
          }
        : undefined;

      // Update existing (no updated_at column on commander_table_displays)
      const { data: display, error } = await getSupabase()
        .from('commander_table_displays')
        .update({
          venue_id,
          table_id,
          device_name: safeDeviceName,
          device_type: safeDeviceType,
          display_mode: safeDisplayMode,
          rotation_screens: safeScreens,
          rotation_interval: safeInterval,
          ...(validatedTournamentId !== undefined ? { clock_tournament_id: validatedTournamentId } : {}),
          ...(mergedConfig !== undefined ? { config: mergedConfig } : {}),
          // Existing heartbeat belongs to the physical screen.
        })
        .eq('id', existing.id)
        .select()
        .maybeSingle();

      if (error) throw error;

      if (!display) return res.status(500).json({ success: false, error: 'Failed To Update Display' });

      return res.status(200).json({
        success: true,
        data: { display, updated: true }
      });
    }

    const initialConfig = {};
    if (safeRotationDeg !== undefined) {
      initialConfig.rotation_deg = safeRotationDeg;
      if (safeRotationDeg === 90 || safeRotationDeg === 270) initialConfig.orientation = 'portrait';
    }
    if (safeOverscanPct !== undefined) initialConfig.overscan_pct = safeOverscanPct;
    if (safeTextScale !== undefined) initialConfig.text_scale = safeTextScale;

    // If the room already designated a Primary Audio TV, mute newly registered sibling TVs automatically.
    try {
      const { data: venueDisplays, error: primaryCheckErr } = await getSupabase()
        .from('commander_table_displays')
        .select('id, config')
        .eq('venue_id', venue_id);
      if (primaryCheckErr) {
        console.warn('[displays/index] Primary audio check warning:', primaryCheckErr.message || primaryCheckErr);
      } else if (Array.isArray(venueDisplays) && venueDisplays.some((d) => d?.config?.primary_audio === true)) {
        initialConfig.primary_audio_only = true;
      }
    } catch { /* non-fatal */ }

    // Create new
    const { data: display, error } = await getSupabase()
      .from('commander_table_displays')
      .insert({
        venue_id,
        table_id,
        device_id: cleanDeviceId,
        device_name: safeDeviceName,
        device_type: safeDeviceType,
        display_mode: safeDisplayMode,
        rotation_screens: safeScreens,
        rotation_interval: safeInterval,
        ...(validatedTournamentId !== undefined ? { clock_tournament_id: validatedTournamentId } : {}),
        ...(Object.keys(initialConfig).length > 0 ? { config: initialConfig } : {}),
        is_online: false,
        last_heartbeat: null
      })
      .select()
      .maybeSingle();

    if (error) throw error;

    if (!display) return res.status(500).json({ success: false, error: 'Failed To Create Display' });

    return res.status(201).json({
      success: true,
      data: { display, created: true }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Register display error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Register Display' }
    });
  }
}
