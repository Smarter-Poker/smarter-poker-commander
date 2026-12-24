/**
 * Table Display Management API
 * GET /api/commander/displays - List displays for venue
 * POST /api/commander/displays - Register new display
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyUnlessRole, DISPLAY_ROLES, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { cleanDeviceType, cleanDisplayMode, cleanRotationScreens, cleanDeviceName } from '../../../src/lib/commander/displayRegistration';
import {
  extractPairingId,
  revokeSingleDeviceCredential,
} from '../../../src/lib/commander/deviceCredential';
import { logAction } from '../../../src/lib/commander/audit';
import {
  pickRestorableTvConfig,
  pruneRemovedDevicesFromFleetSnapshot,
} from '../../../src/lib/commander/tvFleetCleanup';
import {
  TV_ROTATIONS,
  TV_TEXT_SCALE_PCTS,
  normalizeOverscanPct,
  normalizeTvRotation,
  normalizeTvTextScale,
} from '../../../src/lib/commander/tvViewportFit';
import { withoutReconnect } from '../../../src/lib/commander/tvReconnect';
import { isInternalPairingRow } from '../../../src/lib/commander/tvPairing';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const TWO_MINUTES = 2 * 60 * 1000;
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
    } else if (req.method === 'DELETE') {
      return handleBulkDelete(req, res, _staff);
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
        assigned_event:commander_tournaments!commander_table_displays_clock_tournament_id_fkey(name,status),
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


    const enriched = (displays || [])
      .filter((d) => !isInternalPairingRow(d))
      .map(d => ({
        ...d,
        config: withoutReconnect(d.config),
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

    const restoredCfg = pickRestorableTvConfig(body.restore_config);
    const initialConfig = { ...restoredCfg };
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

async function handleBulkDelete(req, res, staff) {
  if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Bulk Removing Displays')) return;

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const staffVenueId = staff && staff !== true ? staff.venue_id : null;
  const venue_id = body.venue_id || req.query?.venue_id || staffVenueId;
  if (!venue_id) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_VENUE', message: 'Venue ID Is Required' }
    });
  }
  if (denyCrossVenue(res, staff, { venue_id }, 'Displays')) return;

  const rawIds = Array.isArray(body.device_ids) ? body.device_ids : [];
  const deviceIds = Array.from(new Set(
    rawIds
      .map((id) => (typeof id === 'string' ? id.trim().slice(0, 128) : ''))
      .filter((id) => id && !isInternalPairingRow({ device_id: id }))
  ));

  if (deviceIds.length === 0) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Select At Least One Device To Remove' }
    });
  }
  if (deviceIds.length > 50) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'At Most 50 Devices Can Be Removed At Once' }
    });
  }

  try {
    const supabase = getSupabase();
    const { data: targets, error: loadErr } = await supabase
      .from('commander_table_displays')
      .select('id, venue_id, device_id, device_name, device_type, config')
      .eq('venue_id', venue_id)
      .in('device_id', deviceIds);

    if (loadErr) throw loadErr;

    const validTargets = (Array.isArray(targets) ? targets : []).filter((row) => !isInternalPairingRow(row));
    if (validTargets.length === 0) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'No Matching Displays Found' }
      });
    }

    const targetIds = validTargets.map((row) => row.device_id);
    const { data: deletedRows, error: delErr } = await supabase
      .from('commander_table_displays')
      .delete()
      .eq('venue_id', venue_id)
      .in('device_id', targetIds)
      .in('id', validTargets.map(row => row.id))
      // Recheck at DELETE time. A TV can reconnect while staff review the list.
      .or(`last_heartbeat.is.null,last_heartbeat.lte.${new Date(Date.now() - TWO_MINUTES).toISOString()}`)
      .select('id, device_id');

    if (delErr) throw delErr;
    const removedIds = (Array.isArray(deletedRows) ? deletedRows : []).map((r) => r.device_id);
    if (removedIds.length === 0) {
      return res.status(409).json({
        success: false,
        error: { code: 'DISPLAY_STATUS_CHANGED', message: 'Device Status Changed Or Recently Active. Refresh And Review Offline Devices.' }
      });
    }

    const removedSet = new Set(removedIds);
    const deletedTargets = validTargets.filter((row) => removedSet.has(row.device_id));

    let deletedPrimaryAudio = false;
    for (const row of deletedTargets) {
      const cfgObj = row.config && typeof row.config === 'object' ? row.config : null;
      if (cfgObj?.primary_audio === true) deletedPrimaryAudio = true;
      const idsToRevoke = Array.from(new Set(
        [cfgObj?.pairing_id, String(row.device_id || '')].filter((id) => id && extractPairingId(String(id)))
      ));
      for (const pid of idsToRevoke) {
        try {
          const revoked = await revokeSingleDeviceCredential(supabase, venue_id, String(pid), {
            updatedBy: staff?.id || null,
          });
          if (revoked?.error) {
            console.warn('[displays/index] Bulk delete revoke warning:', revoked.error?.message || revoked.error);
          }
        } catch (revErr) {
          console.warn('[displays/index] Bulk delete revoke exception:', revErr?.message || revErr);
        }
      }
    }

    if (deletedPrimaryAudio) {
      try {
        const { data: siblings, error: sibErr } = await supabase
          .from('commander_table_displays')
          .select('id, config')
          .eq('venue_id', venue_id);
        if (!sibErr && Array.isArray(siblings) && !siblings.some((s) => s?.config?.primary_audio === true)) {
          for (const sib of siblings) {
            const sCfg = sib?.config && typeof sib.config === 'object' ? { ...sib.config } : null;
            if (!sCfg || sCfg.primary_audio_only !== true) continue;
            delete sCfg.primary_audio_only;
            const { error: sibUpdErr } = await supabase
              .from('commander_table_displays')
              .update({ config: sCfg })
              .eq('id', sib.id);
            if (sibUpdErr) {
              console.warn('[displays/index] Bulk delete clear sibling primary_audio_only warning:', sibUpdErr.message || sibUpdErr);
            }
          }
        }
      } catch (relErr) {
        console.warn('[displays/index] Bulk delete release primary_audio_only warning:', relErr?.message || relErr);
      }
    }

    await pruneRemovedDevicesFromFleetSnapshot(supabase, venue_id, removedIds, {
      updatedBy: staff?.id || null,
    });

    try {
      await logAction(
        { action: 'tv_bulk_deleted', category: 'settings' },
        {
          venueId: venue_id,
          staffId: staff?.id || null,
          targetType: 'commander_device',
          targetId: removedIds[0],
          targetName: `${removedIds.length} Displays`,
          metadata: { removed_ids: removedIds, count: removedIds.length },
          req,
        }
      );
    } catch { /* non-fatal audit warning */ }

    return res.status(200).json({
      success: true,
      data: {
        message: `${removedIds.length} ${removedIds.length === 1 ? 'Display' : 'Displays'} Removed`,
        removed_ids: removedIds,
        removed_count: removedIds.length,
      }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Bulk delete displays error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Remove Displays' }
    });
  }
}
