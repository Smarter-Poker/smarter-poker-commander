import { updateTvObservations } from '../../../../src/lib/commander/tvHeartbeatImpressions';
import { fitsTvConfig } from '../../../../src/lib/commander/tvConfigBudget';
/**
 * Display Config API
 * GET /api/commander/displays/:deviceId/config - Get display config
 * PATCH /api/commander/displays/:deviceId/config - Update display config
 * DELETE /api/commander/displays/:deviceId/config - Remove display
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import {
  guardStaffOrTvRead,
  extractPairingId,
  revokeSingleDeviceCredential,
} from '../../../../src/lib/commander/deviceCredential';
import { isInternalPairingRow } from '../../../../src/lib/commander/tvPairing';
import { denyUnlessRole, DISPLAY_ROLES, MANAGER_ROLES } from '../../../../src/lib/commander/roleGuard';
import { cleanDeviceType, cleanDisplayMode, cleanRotationScreens, cleanDeviceName } from '../../../../src/lib/commander/displayRegistration';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { fetchVenueTimeZone } from '../../../../src/lib/commander/venueTimeZone';
import { cleanTvSchedule, effectiveDisplay } from '../../../../src/lib/commander/tvSchedule';
import {
  TV_ORIENTATIONS,
  sanitizeTvChimeProfiles,
  normalizeWallSlice,
  normalizeFallbackScreen,
} from '../../../../src/lib/commander/displayPrefs';
import { TV_ROTATIONS, TV_TEXT_SCALE_PCTS, normalizeOverscanPct, normalizeTvTextScale } from '../../../../src/lib/commander/tvViewportFit';
import { sanitizeDisplaySlides } from '../../../../src/lib/commander/tvSlides';
import { sanitizeWallZoneName, normalizeStaggerIndex } from '../../../../src/lib/commander/tvWallZones';
import { normalizeTvZone } from '../../../../src/lib/commander/tvZones';
import { TV_AMBIENT_MODES } from '../../../../src/lib/commander/tvAmbientTheme';
import { logAction } from '../../../../src/lib/commander/audit';
import { cleanTvClockView } from '../../../../src/lib/commander/clockTvView';
import {
  CLONEABLE_TV_CONFIG_KEYS,
  sanitizeLocationNote,
  normalizeSortOrder,
  pruneRemovedDevicesFromFleetSnapshot,
} from '../../../../src/lib/commander/tvFleetCleanup';
import {
  readExpectedUpdatedAt,
  timestampsMatch,
  nextUpdatedAt,
  sendConcurrentModification,
} from '../../../../src/lib/commander/optimisticConcurrency';
import { withoutReconnect } from '../../../../src/lib/commander/tvReconnect';

export const MAX_RECONNECT_FUTURE_SKEW_MS = 300_000;

/**
 * H-35: Reject/strip raw staff writes to `config.telemetry.reconnect` (and pairing
 * secrets) and reject any future `reconnect.at` timestamp (> nowMs + 300_000) so no
 * caller can plant a year-2099 persistent TV reconnect backdoor via PATCH.
 */
export function sanitizeStaffDisplayConfigWrite(rawConfig, existingConfig, nowMs = Date.now()) {
  if (rawConfig === null) return { ok: true, config: {} };
  if (typeof rawConfig !== 'object' || Array.isArray(rawConfig) || JSON.stringify(rawConfig).length > 4000) {
    return { ok: false, error: 'Invalid Display Config' };
  }

  const existingObj = existingConfig && typeof existingConfig === 'object' && !Array.isArray(existingConfig)
    ? existingConfig
    : {};
  const existingTele = existingObj.telemetry && typeof existingObj.telemetry === 'object' && !Array.isArray(existingObj.telemetry)
    ? existingObj.telemetry
    : null;
  const existingReconnect = existingTele?.reconnect && typeof existingTele.reconnect === 'object'
    ? existingTele.reconnect
    : null;

  if (rawConfig.telemetry !== undefined && rawConfig.telemetry !== null) {
    if (typeof rawConfig.telemetry !== 'object' || Array.isArray(rawConfig.telemetry)) {
      return { ok: false, error: 'Invalid Display Telemetry Config' };
    }
    if (Object.prototype.hasOwnProperty.call(rawConfig.telemetry, 'reconnect') && rawConfig.telemetry.reconnect !== undefined) {
      const rec = rawConfig.telemetry.reconnect;
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
        return { ok: false, error: 'Direct Display Reconnect Key Writes Are Forbidden' };
      }
      if (rec.at !== undefined) {
        const atMs = typeof rec.at === 'number' ? rec.at : Date.parse(String(rec.at));
        if (!Number.isFinite(atMs) || atMs > nowMs + MAX_RECONNECT_FUTURE_SKEW_MS) {
          return { ok: false, error: 'Reconnect Timestamp Cannot Exceed Current Time' };
        }
      }
      if (
        !existingReconnect
        || typeof rec.h !== 'string'
        || rec.h !== existingReconnect.h
        || String(rec.at ?? '') !== String(existingReconnect.at ?? '')
      ) {
        return { ok: false, error: 'Direct Display Reconnect Key Writes Are Forbidden' };
      }
    }
  }

  const cleaned = { ...rawConfig };
  delete cleaned.poll_secret_hash;
  delete cleaned.pair_code;

  if (cleaned.telemetry && typeof cleaned.telemetry === 'object' && !Array.isArray(cleaned.telemetry)) {
    const { reconnect: _strippedReconnect, ...restTele } = cleaned.telemetry;
    cleaned.telemetry = { ...restTele };
  }

  // Preserve an existing heartbeat-minted reconnect hash ONLY if its stored timestamp is valid & non-future.
  if (existingReconnect && typeof existingReconnect.h === 'string' && /^[0-9a-f]{64}$/.test(existingReconnect.h)) {
    const exAtMs = typeof existingReconnect.at === 'number'
      ? existingReconnect.at
      : Date.parse(String(existingReconnect.at || ''));
    if (Number.isFinite(exAtMs) && exAtMs <= nowMs + MAX_RECONNECT_FUTURE_SKEW_MS) {
      cleaned.telemetry = {
        ...(cleaned.telemetry && typeof cleaned.telemetry === 'object' ? cleaned.telemetry : {}),
        reconnect: { h: existingReconnect.h, at: new Date(exAtMs).toISOString() },
      };
    }
  }

  return { ok: true, config: cleaned };
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('displays/[deviceId]/config');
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

    const { deviceId } = req.query;

    if (req.method === 'GET') {
      const _staff = await guardStaffOrTvRead(req, res, getSupabase, { allowKinds: ['tv', 'kiosk'] });
      if (!_staff) return;
      return handleGet(req, res, deviceId, _staff);
    }

    // Auth guard: require staff auth for mutations
    const _staff = await guardStaff(req, res);
    if (!_staff) return;

    // Route audit 2026-12-10 (CMD-G): changing or removing a paired TV is a
    // Displays page action; any staff session could do both. Reading stays
    // open to staff and the paired TV itself.
    if ((req.method === 'PATCH' || req.method === 'DELETE')
      && denyUnlessRole(res, _staff, DISPLAY_ROLES, 'Changing A Display')) return;
    if (req.method === 'PATCH') {
      // 2026-07-25 audit fix: pass the verified staff for venue scoping
      return handlePatch(req, res, deviceId, _staff);
    } else if (req.method === 'DELETE') {
      return handleDelete(req, res, deviceId, _staff);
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

async function handleGet(req, res, deviceId, staff) {
  try {
    const { data: display, error } = await getSupabase()
      .from('commander_table_displays')
      .select(`
        *,
        commander_tables (
          id,
          table_number,
          table_name
        )
      `)
      .eq('device_id', deviceId)
      .maybeSingle();

    if (error) {
      console.warn('Get config query error:', error.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Get Config' }
      });
    }

    if (!display || isInternalPairingRow(display)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Display Not Found' }
      });
    }

    if (denyCrossVenue(res, staff, display, 'Display')) return;

    // A paired TV credential is bound to its own device_id (and /tv kiosk tokens carry pairing_id === device_id).
    if (staff?.isTvDevice) {
      if (staff.device?.kind === 'tv' && staff.device.device_id !== display.device_id) {
        return res.status(403).json({
          success: false,
          error: { code: 'WRONG_DEVICE', message: 'This TV Can Only Read Its Own Configuration' }
        });
      }
      const kioskBoundId = staff.device?.kind === 'kiosk' ? staff.device?.pairing_id : null;
      if (kioskBoundId && kioskBoundId.startsWith('tv-') && kioskBoundId !== display.device_id) {
        return res.status(403).json({
          success: false,
          error: { code: 'WRONG_DEVICE', message: 'This TV Can Only Read Its Own Configuration' }
        });
      }

      // Paired TV read-only PA telemetry heartbeat persistence (?audio_blocked=1|0&drift_ms=...&last_pa_played_at=...)
      const q = req.query || {};
      const hasTelemetryQuery = q.audio_blocked !== undefined || q.drift_ms !== undefined || q.last_pa_played_at !== undefined;
      if (hasTelemetryQuery) {
        const curCfg = display.config && typeof display.config === 'object' && !Array.isArray(display.config)
          ? display.config
          : {};
        const telemetryPatch = {};
        if (q.audio_blocked !== undefined) {
          const rawAb = String(q.audio_blocked).trim().toLowerCase();
          if (rawAb === '1' || rawAb === 'true') telemetryPatch.audio_blocked = true;
          else if (rawAb === '0' || rawAb === 'false') telemetryPatch.audio_blocked = false;
        }
        if (q.drift_ms !== undefined && q.drift_ms !== '') {
          const rawDrift = Number(q.drift_ms);
          if (Number.isFinite(rawDrift)) {
            telemetryPatch.drift_ms = Math.max(-300000, Math.min(300000, Math.round(rawDrift)));
          }
        }
        if (q.last_pa_played_at !== undefined && q.last_pa_played_at !== '') {
          const parsedMs = Date.parse(String(q.last_pa_played_at));
          if (Number.isFinite(parsedMs)) {
            telemetryPatch.last_pa_played_at = new Date(parsedMs).toISOString();
          }
        }
        const changed = Object.entries(telemetryPatch).some(([k, v]) => curCfg[k] !== v);
        if (changed) {
          // Reading PA settings cannot mark a TV online or overwrite a newer room edit.
          if (await updateTvObservations(getSupabase(), display, telemetryPatch)) {
            display.config = { ...curCfg, ...telemetryPatch };
          }
        }
      }
    }

    // 2026-12-11 (lane 2): the TV's time-of-day schedule is evaluated here,
    // when the TV reads its settings. display_mode / rotation_screens are
    // what the TV should show now (the stored values stay in
    // stored_display_mode / stored_rotation_screens) and `dimmed` is true
    // during the room's marked closed hours. See src/lib/commander/tvSchedule.js.
    const timeZone = await fetchVenueTimeZone(getSupabase(), display.venue_id);
    const evaluated = effectiveDisplay(display, new Date(), timeZone);

    // Optional Room-Close Auto-Dim & Venue Low-Bandwidth Mode: read venue settings
    // so paired TVs inherit room_open auto-dim and cellular failover settings.
    evaluated.auto_dimmed_by_room_close = false;
    evaluated.low_bandwidth_mode = false;
    const { data: vSettings, error: vSetErr } = await getSupabase()
      .from('commander_venue_settings')
      .select('room_open, tv_automation:desk_customization->tc_config->tv_automation')
      .eq('venue_id', display.venue_id)
      .maybeSingle();
    if (vSetErr) {
      console.warn('[displays/config] venue settings lookup warning:', vSetErr.message || vSetErr);
    } else if (vSettings) {
      const tvAuto =
        vSettings?.tv_automation !== undefined
          ? vSettings.tv_automation
          : vSettings?.desk_customization?.tc_config?.tv_automation;
      if (!evaluated.dimmed && vSettings.room_open === false && tvAuto?.auto_dim_when_room_closed === true) {
        evaluated.dimmed = true;
        evaluated.auto_dimmed_by_room_close = true;
      }
      if (tvAuto?.low_bandwidth_mode === true) {
        evaluated.low_bandwidth_mode = true;
      }
    }

    // Automatic Primary Audio Failover Leader Election: when a room locks PA audio
    // to a designated Primary Audio TV (`primary_audio_only === true`) and every
    // configured Primary TV has been offline for >180s, deterministically elect
    // one online room TV (`telemetry.audio_unlocked === true` first, then
    // `String(device_id)` ascending) so the room never goes silent and never echoes.
    evaluated.failover_primary_audio = false;
    if (evaluated.config?.primary_audio_only === true && evaluated.config?.primary_audio !== true) {
      const { data: venueDisplays, error: failoverErr } = await getSupabase()
        .from('commander_table_displays')
        .select('device_id, device_type, last_heartbeat, config')
        .eq('venue_id', display.venue_id);
      if (failoverErr) {
        console.warn('[displays/config] primary audio failover lookup warning:', failoverErr.message || failoverErr);
      } else if (Array.isArray(venueDisplays)) {
        const nowMs = Date.now();
        const FAILOVER_ONLINE_WINDOW_MS = 180_000;
        const isRoomTvRow = (row) => (
          Boolean(row)
          && !isInternalPairingRow(row)
          && ['tv', 'monitor', 'projector'].includes(String(row.device_type || '').toLowerCase())
        );
        const isOnlineRoomTv = (row) => {
          if (!isRoomTvRow(row)) return false;
          const hbMs = row.last_heartbeat ? new Date(row.last_heartbeat).getTime() : NaN;
          return Number.isFinite(hbMs) && (nowMs - hbMs) <= FAILOVER_ONLINE_WINDOW_MS;
        };
        const venueTvs = venueDisplays.filter(isRoomTvRow);
        const primaryTvs = venueTvs.filter((row) => row.config?.primary_audio === true);
        if (primaryTvs.length > 0 && !primaryTvs.some(isOnlineRoomTv)) {
          const onlineCandidates = venueTvs
            .filter(isOnlineRoomTv)
            .sort((a, b) => {
              const aUnlocked = a.config?.telemetry?.audio_unlocked === true ? 1 : 0;
              const bUnlocked = b.config?.telemetry?.audio_unlocked === true ? 1 : 0;
              if (bUnlocked !== aUnlocked) return bUnlocked - aUnlocked;
              const idA = String(a.device_id || '');
              const idB = String(b.device_id || '');
              return idA < idB ? -1 : (idA > idB ? 1 : 0);
            });
          const leader = onlineCandidates[0] || null;
          if (leader && String(leader.device_id) === String(display.device_id)) {
            evaluated.failover_primary_audio = true;
          }
        }
      }
    }

    const safeConfigForCaller = staff?.isTvDevice ? evaluated.config : withoutReconnect(evaluated.config);
    return res.status(200).json({
      success: true,
      data: {
        display: {
          ...evaluated,
          config: safeConfigForCaller,
          failover_primary_audio: Boolean(evaluated.failover_primary_audio),
          time_zone: timeZone,
        },
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[displays/config] Get config error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Get Config' }
    });
  }
}

async function handlePatch(req, res, deviceId, staff) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const {
    table_id,
    device_name,
    device_type,
    display_mode,
    rotation_screens,
    rotation_interval,
    config
  } = body;

  try {
    // 2026-07-25 audit fix: the display must belong to the staff member's
    // venue - a valid session at any venue could previously edit any display.
    const { data: existing, error: loadError } = await getSupabase()
      .from('commander_table_displays')
      .select('id, venue_id, device_id, device_name, device_type, config, display_mode, rotation_screens, rotation_interval, clock_tournament_id, assignment_locked, assignment_version, updated_at')
      .eq('device_id', deviceId)
      .maybeSingle();

    if (loadError) {
      console.warn('Load display for patch error:', loadError.message || loadError);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Load Display' }
      });
    }

    if (!existing || isInternalPairingRow(existing)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Display Not Found' }
      });
    }
    if (denyCrossVenue(res, staff, existing, 'Display')) return;

    const expectedUpdatedAt = readExpectedUpdatedAt(body, req.headers);
    const expectedVersion = body.expected_assignment_version;
    if ((expectedVersion !== undefined && expectedVersion !== existing.assignment_version)
      || (expectedUpdatedAt && !timestampsMatch(existing.updated_at, expectedUpdatedAt))) {
      return sendConcurrentModification(res, existing.updated_at || null);
    }

    // Validate table_id belongs to this venue when non-null
    if (table_id !== undefined && table_id !== null && table_id !== '') {
      const { data: tableRow, error: tableErr } = await getSupabase()
        .from('commander_tables')
        .select('id, venue_id')
        .eq('id', table_id)
        .maybeSingle();

      if (tableErr) {
        console.warn('Validate display table_id error:', tableErr.message || tableErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Validate Table' }
        });
      }
      if (!tableRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Table Not Found' }
        });
      }
      if (denyCrossVenue(res, staff, tableRow, 'Table')) return;
    }

    // updated_at is explicitly advanced below via nextUpdatedAt() for optimistic CAS.
    const updates = {};

    if (table_id !== undefined) updates.table_id = table_id || null;
    // Route audit 2026-12-10 (CMD-G): a TV moves to the screen named by its
    // display_mode, so only the known device types, modes and screens are
    // stored (the same lists POST /api/displays applies).
    const bad = (message) => res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message } });
    if (body.assignment_locked !== undefined) {
      if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Locking TV Assignments')) return;
      if (typeof body.assignment_locked !== 'boolean') return bad('Invalid Assignment Lock');
      updates.assignment_locked = body.assignment_locked;
    }
    if (body.clock_tournament_id !== undefined) {
      const eventId = body.clock_tournament_id;
      if (eventId !== null) {
        if (typeof eventId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(eventId)) return bad('Invalid Tournament');
        const { data: event, error } = await getSupabase().from('commander_tournaments')
          .select('id').eq('id', eventId).eq('venue_id', existing.venue_id).maybeSingle();
        if (error) throw error;
        if (!event) return bad('Tournament Is Unavailable In This Venue');
      }
      updates.clock_tournament_id = eventId;
    }
    if (device_name !== undefined) updates.device_name = cleanDeviceName(device_name, `Display ${String(deviceId).slice(-4)}`);
    if (device_type !== undefined) {
      const safe = cleanDeviceType(device_type);
      if (!safe) return bad('Unknown Device Type');
      updates.device_type = safe;
    }
    if (display_mode !== undefined) {
      const safe = cleanDisplayMode(display_mode);
      if (!safe) return bad('Unknown Display Mode');
      updates.display_mode = safe;
    }
    if (rotation_screens !== undefined) {
      // An emptied playlist is stored as empty, as before; a list naming
      // only unknown screens is refused.
      const emptied = Array.isArray(rotation_screens) && rotation_screens.length === 0;
      const safe = emptied ? [] : cleanRotationScreens(rotation_screens);
      if (!safe) return bad('Unknown Rotation Screen');
      updates.rotation_screens = safe;
    }
    if (rotation_interval !== undefined) {
      updates.rotation_interval = Math.min(300, Math.max(5, Number(rotation_interval) || 30));
    }
    if (config !== undefined) {
      const sanitizedCfg = sanitizeStaffDisplayConfigWrite(config, existing.config, Date.now());
      if (!sanitizedCfg.ok) {
        return bad(sanitizedCfg.error);
      }
      updates.config = sanitizedCfg.config;
    }

    // 2026-12-11 (lane 2): the schedule, the saved standard screen and the
    // hand-sent hold all live in the existing `config` JSON; each is merged
    // into the stored config, the other keys are kept.
    const baseConfig = updates.config !== undefined
      ? (updates.config || {})
      : (existing.config && typeof existing.config === 'object' && !Array.isArray(existing.config) ? existing.config : {});
    let nextConfig = null;
    if (body.floor_table_id !== undefined) {
      nextConfig = { ...baseConfig };
      if (body.floor_table_id === null) delete nextConfig.floor_table_id;
      else {
        if (typeof body.floor_table_id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.floor_table_id)) return bad('Invalid Table');
        const { data: table, error } = await getSupabase().from('commander_tables')
          .select('id').eq('id', body.floor_table_id).eq('venue_id', existing.venue_id).maybeSingle();
        if (error) throw error;
        if (!table) return bad('Table Unavailable In This Venue');
        nextConfig.floor_table_id = table.id;
      }
    }
    if (body.ambient_mode !== undefined) {
      if (!TV_AMBIENT_MODES.includes(body.ambient_mode)) return bad('Invalid Ambient Mode');
      nextConfig = { ...(nextConfig || baseConfig), ambient_mode: body.ambient_mode };
    }
    if (body.tv_schedule !== undefined) {
      const cleaned = cleanTvSchedule(body.tv_schedule);
      if (cleaned.error) return bad(cleaned.error);
      nextConfig = { ...(nextConfig || baseConfig) };
      if (cleaned.schedule) nextConfig.tv_schedule = cleaned.schedule;
      else delete nextConfig.tv_schedule;
      delete nextConfig.schedule_hold_at;
    }
    if (body.save_as_standard === true) {
      nextConfig = { ...(nextConfig || baseConfig) };
      nextConfig.standard = {
        display_mode: updates.display_mode ?? existing.display_mode ?? 'rotation',
        rotation_screens: updates.rotation_screens ?? existing.rotation_screens ?? [],
        rotation_interval: updates.rotation_interval ?? existing.rotation_interval ?? 30,
      };
    }
    if (body.force_reload === true || body.action === 'force_reload') {
      const nowMs = Date.now();
      const rawDelay = Number(body.reload_delay_ms);
      const reloadDelayMs = Number.isFinite(rawDelay) && rawDelay > 0
        ? Math.min(120000, Math.round(rawDelay))
        : 0;
      nextConfig = {
        ...(nextConfig || baseConfig),
        force_reload_nonce: nowMs,
        reload_requested_at: new Date(nowMs).toISOString(),
        reload_delay_ms: reloadDelayMs,
      };
    }
    if (body.orientation !== undefined) {
      const orient = String(body.orientation || '').trim().toLowerCase();
      if (!TV_ORIENTATIONS.includes(orient)) return bad('Orientation Must Be Landscape Or Portrait');
      nextConfig = {
        ...(nextConfig || baseConfig),
        orientation: orient,
        // Switching explicitly to landscape clears any prior 90/270 software rotation
        // unless the same request explicitly passes a rotation_deg.
        ...(orient === 'landscape' && body.rotation_deg === undefined ? { rotation_deg: 0 } : {}),
      };
    }
    if (body.rotation_deg !== undefined) {
      const rot = Number(body.rotation_deg);
      if (!TV_ROTATIONS.includes(rot)) return bad('Rotation Must Be 0, 90, Or 270 Degrees');
      nextConfig = {
        ...(nextConfig || baseConfig),
        rotation_deg: rot,
        // Keep orientation synchronized in both directions so switching 90/270 -> 0
        // restores landscape instead of leaving the TV trapped in portrait layout.
        ...(body.orientation === undefined ? { orientation: (rot === 90 || rot === 270) ? 'portrait' : 'landscape' } : {}),
      };
    }
    if (body.overscan_pct !== undefined) {
      const rawOver = Number(body.overscan_pct);
      if (!Number.isFinite(rawOver) || rawOver < 0 || rawOver > 5) {
        return bad('Overscan Must Be Between 0 And 5 Percent');
      }
      nextConfig = { ...(nextConfig || baseConfig), overscan_pct: normalizeOverscanPct(rawOver) };
    }
    if (body.theme_override !== undefined) {
      if (body.theme_override === null) {
        nextConfig = { ...(nextConfig || baseConfig) };
        delete nextConfig.theme_override;
      } else if (typeof body.theme_override === 'string') {
        const cleanTheme = body.theme_override.trim().toLowerCase();
        if (!['follow', 'dark', 'light'].includes(cleanTheme)) {
          return bad('Theme Override Must Be Follow, Dark, Or Light');
        }
        nextConfig = { ...(nextConfig || baseConfig) };
        if (cleanTheme === 'follow') delete nextConfig.theme_override;
        else nextConfig.theme_override = cleanTheme;
      } else {
        return bad('Theme Override Must Be Follow, Dark, Or Light');
      }
    }
    if (body.text_scale !== undefined) {
      const rawScale = Number(body.text_scale);
      if (!TV_TEXT_SCALE_PCTS.includes(rawScale)) {
        return bad('Text Scale Must Be 100, 112, Or 125 Percent');
      }
      nextConfig = { ...(nextConfig || baseConfig), text_scale: normalizeTvTextScale(rawScale) };
    }
    const wasPrimaryAudio = baseConfig.primary_audio === true;
    const isUnpairStick = body.unpair_stick === true || body.action === 'unpair_stick';
    let unpairIdsToRevoke = [];
    if (isUnpairStick) {
      nextConfig = { ...(nextConfig || baseConfig) };
      unpairIdsToRevoke = Array.from(new Set(
        [nextConfig.pairing_id, String(deviceId || '')].filter((id) => id && extractPairingId(String(id)))
      ));
      delete nextConfig.pairing_id;
      delete nextConfig.pair_code;
      delete nextConfig.paired_at;
      delete nextConfig.telemetry;
      if (wasPrimaryAudio) {
        nextConfig.primary_audio = false;
      }
      nextConfig.unpaired_at = new Date().toISOString();
      updates.is_online = false;
    }
    if (body.identify === true || body.action === 'identify') {
      nextConfig = { ...(nextConfig || baseConfig), identify_until: Date.now() + 10000 };
    }
    if (body.commissioning_grid !== undefined) {
      nextConfig = { ...(nextConfig || baseConfig) };
      if (body.commissioning_grid === true) {
        nextConfig.commissioning_until = Date.now() + 90000;
      } else {
        delete nextConfig.commissioning_until;
      }
    }
    if (body.commissioning_until !== undefined) {
      nextConfig = { ...(nextConfig || baseConfig) };
      if (body.commissioning_until === null || body.commissioning_until === false || body.commissioning_until === 0) {
        delete nextConfig.commissioning_until;
      } else {
        const untilMs = Number(body.commissioning_until);
        if (!Number.isFinite(untilMs) || untilMs < 0) return bad('Invalid Commissioning Expiration');
        nextConfig.commissioning_until = Math.round(untilMs);
      }
    }
    if (body.commissioned_at !== undefined) {
      nextConfig = { ...(nextConfig || baseConfig) };
      if (body.commissioned_at === null || body.commissioned_at === false || body.commissioned_at === '') {
        delete nextConfig.commissioned_at;
      } else if (body.commissioned_at === true) {
        nextConfig.commissioned_at = new Date().toISOString();
      } else {
        const parsedMs = Date.parse(String(body.commissioned_at));
        if (!Number.isFinite(parsedMs)) return bad('Invalid Commissioned Timestamp');
        nextConfig.commissioned_at = new Date(parsedMs).toISOString();
      }
    }
    if (body.wall_zone !== undefined) {
      nextConfig = { ...(nextConfig || baseConfig) };
      const cleanedZone = sanitizeWallZoneName(body.wall_zone);
      if (cleanedZone) nextConfig.wall_zone = cleanedZone;
      else delete nextConfig.wall_zone;
    }
    if (body.stagger_index !== undefined) {
      nextConfig = {
        ...(nextConfig || baseConfig),
        stagger_index: normalizeStaggerIndex(body.stagger_index),
      };
    }
    if (body.slide_step === 1 || body.slide_step === -1) {
      const curList = Array.isArray(updates.rotation_screens ?? existing.rotation_screens)
        ? [...(updates.rotation_screens ?? existing.rotation_screens)]
        : ['waitlist', 'high_hand', 'promotions'];
      if (curList.length > 1) {
        const rotated = body.slide_step > 0
          ? [...curList.slice(1), curList[0]]
          : [curList[curList.length - 1], ...curList.slice(0, -1)];
        updates.rotation_screens = rotated;
      }
      nextConfig = {
        ...(nextConfig || baseConfig),
        slide_step_at: new Date().toISOString(),
        slide_step_dir: body.slide_step,
      };
    }
    if (body.zone !== undefined) {
      const cleanZone = normalizeTvZone(body.zone);
      if (cleanZone === null) return bad('Zone Name Must Be Letters, Numbers, Hyphens, Or Underscores (Max 32)');
      nextConfig = { ...(nextConfig || baseConfig) };
      if (cleanZone) nextConfig.zone = cleanZone;
      else delete nextConfig.zone;
    }
    if (body.is_canary !== undefined) {
      nextConfig = { ...(nextConfig || baseConfig), is_canary: Boolean(body.is_canary) };
    }
    if (body.dim_mode !== undefined) {
      const dm = String(body.dim_mode || '').trim().toLowerCase();
      if (!['branded', 'oled_black', 'blackout'].includes(dm)) {
        return bad('Dim Mode Must Be Branded, OLED Black, Or Blackout');
      }
      nextConfig = { ...(nextConfig || baseConfig), dim_mode: dm };
    }
    if (body.wall_slice !== undefined) {
      const slice = normalizeWallSlice(body.wall_slice);
      if (slice === null) {
        return bad('Wall Slice Must Be 1/2, 2/2, 1/3, 2/3, 3/3, Or Empty');
      }
      nextConfig = { ...(nextConfig || baseConfig) };
      if (slice) nextConfig.wall_slice = slice;
      else delete nextConfig.wall_slice;
    }
    if (body.fallback_screen !== undefined) {
      const fb = normalizeFallbackScreen(body.fallback_screen);
      if (fb === null) {
        return bad('Invalid Fallback Screen');
      }
      nextConfig = { ...(nextConfig || baseConfig) };
      if (fb) nextConfig.fallback_screen = fb;
      else delete nextConfig.fallback_screen;
    }
    if (body.sync_playlist !== undefined) {
      nextConfig = { ...(nextConfig || baseConfig), sync_playlist: Boolean(body.sync_playlist) };
    }
    if (body.playlist_offset !== undefined) {
      const offNum = Number(body.playlist_offset);
      if (!Number.isInteger(offNum) || offNum < 0 || offNum > 10) {
        return bad('Playlist Offset Must Be Between 0 And 10');
      }
      nextConfig = { ...(nextConfig || baseConfig), playlist_offset: offNum };
    }
    if (body.calibration_grid !== undefined || body.action === 'calibration_grid') {
      nextConfig = { ...(nextConfig || baseConfig) };
      if (body.calibration_grid === false) {
        delete nextConfig.calibration_until;
      } else {
        nextConfig.calibration_until = Date.now() + 20000;
      }
    }
    if (body.test_audio === true || body.action === 'test_audio') {
      nextConfig = { ...(nextConfig || baseConfig), audio_test_nonce: Date.now() };
    }
    if (body.pa_volume !== undefined) {
      const rawVol = Number(body.pa_volume);
      if (typeof body.pa_volume === 'boolean' || !Number.isFinite(rawVol) || rawVol < 0 || rawVol > 100) {
        return bad('PA Volume Must Be An Integer Between 0 And 100');
      }
      nextConfig = { ...(nextConfig || baseConfig), pa_volume: Math.round(rawVol) };
    }
    if (body.pa_muted !== undefined) {
      if (typeof body.pa_muted !== 'boolean') {
        return bad('PA Muted Must Be True Or False');
      }
      nextConfig = { ...(nextConfig || baseConfig), pa_muted: body.pa_muted };
    }
    if (body.pa_eq_preset !== undefined) {
      const eq = String(body.pa_eq_preset || '').trim().toLowerCase();
      if (!['standard', 'crowded_room', 'large_hall'].includes(eq)) {
        return bad('PA EQ Preset Must Be Standard, Crowded Room, Or Large Hall');
      }
      nextConfig = { ...(nextConfig || baseConfig), pa_eq_preset: eq };
    }
    if (body.pa_chime_preset !== undefined) {
      const chime = String(body.pa_chime_preset || '').trim().toLowerCase();
      if (!['none', 'classic_chime', 'wsop_bell', 'soft_gong'].includes(chime)) {
        return bad('PA Chime Preset Must Be None, Classic Chime, WSOP Bell, Or Soft Gong');
      }
      nextConfig = { ...(nextConfig || baseConfig), pa_chime_preset: chime };
    }
    if (body.trigger_test_chime === true) {
      nextConfig = { ...(nextConfig || baseConfig), remote_chime_nonce: String(Date.now()) };
    }
    const isHardRepair = body.hard_repair === true || body.action === 'hard_repair';
    if (isHardRepair) {
      nextConfig = { ...(nextConfig || baseConfig), hard_repair_nonce: Date.now() };
    }
    const isCloneFrom = body.action === 'clone_from';
    let clonedSourceId = '';
    if (isCloneFrom) {
      const srcId = typeof body.source_device_id === 'string' ? body.source_device_id.trim().slice(0, 128) : '';
      if (!srcId || srcId === deviceId || isInternalPairingRow({ device_id: srcId })) {
        return bad('Select A Different Source TV To Clone From');
      }
      const { data: srcRow, error: srcErr } = await getSupabase()
        .from('commander_table_displays')
        .select('device_id, device_name, device_type, venue_id, display_mode, rotation_screens, rotation_interval, clock_tournament_id, config')
        .eq('device_id', srcId)
        .eq('venue_id', existing.venue_id)
        .maybeSingle();
      if (srcErr) {
        console.warn('[displays/config] clone_from source lookup error:', srcErr.message || srcErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Could Not Load Source TV Settings' },
        });
      }
      if (!srcRow || isInternalPairingRow(srcRow)) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Source TV Not Found In This Venue' },
        });
      }
      const srcCfg = srcRow.config && typeof srcRow.config === 'object' && !Array.isArray(srcRow.config)
        ? srcRow.config
        : {};
      const CLONEABLE_KEYS = CLONEABLE_TV_CONFIG_KEYS;
      const merged = { ...(nextConfig || baseConfig) };
      for (const k of CLONEABLE_KEYS) {
        if (srcCfg[k] !== undefined) merged[k] = srcCfg[k];
        else delete merged[k];
      }
      nextConfig = merged;
      updates.display_mode = srcRow.display_mode || 'rotation';
      updates.rotation_screens = Array.isArray(srcRow.rotation_screens) ? srcRow.rotation_screens : ['waitlist', 'high_hand', 'promotions'];
      updates.rotation_interval = Math.min(300, Math.max(5, Number(srcRow.rotation_interval) || 30));
      updates.clock_tournament_id = srcRow.clock_tournament_id || null;
      clonedSourceId = srcRow.device_id;
    }
    if (body.audio_chimes !== undefined) {
      nextConfig = { ...(nextConfig || baseConfig), audio_chimes: Boolean(body.audio_chimes) };
    }
    if (body.voice_callouts !== undefined) {
      nextConfig = { ...(nextConfig || baseConfig), voice_callouts: Boolean(body.voice_callouts) };
    }
    if (body.zone_voice !== undefined) {
      nextConfig = { ...(nextConfig || baseConfig) };
      if (body.zone_voice === null || body.zone_voice === '') {
        delete nextConfig.zone_voice;
      } else {
        const cleanZoneVoice = String(body.zone_voice || '').trim().toLowerCase();
        if (!['gideon', 'helena', 'fraser', 'mateo'].includes(cleanZoneVoice)) {
          return bad('Zone Voice Must Be Gideon, Helena, Fraser, Or Mateo');
        }
        nextConfig.zone_voice = cleanZoneVoice;
      }
    }
    const primaryAudioRequested = body.primary_audio !== undefined;
    const primaryAudioValue = Boolean(body.primary_audio);
    if (primaryAudioRequested || (isUnpairStick && wasPrimaryAudio)) {
      nextConfig = {
        ...(nextConfig || baseConfig),
        primary_audio: primaryAudioValue,
        ...(primaryAudioValue ? { primary_audio_only: false } : {}),
      };
    }
    if (body.audio_profile !== undefined) {
      if (body.audio_profile === null) {
        nextConfig = { ...(nextConfig || baseConfig) };
        delete nextConfig.audio_profile;
      } else if (typeof body.audio_profile === 'object' && !Array.isArray(body.audio_profile)) {
        nextConfig = {
          ...(nextConfig || baseConfig),
          audio_profile: sanitizeTvChimeProfiles(body.audio_profile),
        };
      } else {
        return bad('Invalid Audio Profile');
      }
    }
    if (body.stream_overlay !== undefined) {
      if (body.stream_overlay === null) {
        nextConfig = { ...(nextConfig || baseConfig) };
        delete nextConfig.stream_overlay;
      } else if (typeof body.stream_overlay === 'object' && !Array.isArray(body.stream_overlay)) {
        const so = body.stream_overlay;
        const cleanSo = {
          ...(so.tournament_id ? { tournament_id: String(so.tournament_id).trim().slice(0, 64) } : {}),
          ...(so.table_number != null && Number.isFinite(Number(so.table_number)) ? { table_number: Math.round(Number(so.table_number)) } : {}),
          bg: so.bg === 'chroma' ? 'chroma' : 'transparent',
          position: so.position === 'top' ? 'top' : 'bottom',
        };
        nextConfig = { ...(nextConfig || baseConfig), stream_overlay: cleanSo };
      } else {
        return bad('Invalid Stream Overlay Config');
      }
    }
    if (
      updates.display_mode === 'stream_overlay'
      && existing.display_mode !== 'stream_overlay'
      && !(nextConfig || baseConfig).pre_stream_restore
    ) {
      nextConfig = {
        ...(nextConfig || baseConfig),
        pre_stream_restore: {
          display_mode: existing.display_mode || 'rotation',
          rotation_screens: Array.isArray(existing.rotation_screens) ? existing.rotation_screens : [],
          rotation_interval: Number(existing.rotation_interval) || 30,
          clock_tournament_id: existing.clock_tournament_id || null,
        },
      };
    }
    // 2026-12-14: this TV's own clock preset, screen and portrait choice (clockTvView.js).
    if (body.clock_view !== undefined) {
      if (body.clock_view !== null && (typeof body.clock_view !== 'object' || Array.isArray(body.clock_view))) return bad('Invalid Clock Layout');
      const view = cleanTvClockView(body.clock_view);
      if (view?.preset_id) {
        const { data: presetRow, error: presetErr } = await getSupabase().from('commander_clock_presets')
          .select('id').eq('id', view.preset_id).eq('venue_id', existing.venue_id).maybeSingle();
        if (presetErr) throw presetErr;
        if (!presetRow) return bad('That Clock Preset Is Not In This Room');
      }
      nextConfig = { ...(nextConfig || baseConfig) };
      if (view) nextConfig.clock_view = view;
      else delete nextConfig.clock_view;
    }
    if (body.location_note !== undefined) {
      nextConfig = { ...(nextConfig || baseConfig) };
      const cleanedNote = sanitizeLocationNote(body.location_note);
      if (cleanedNote) nextConfig.location_note = cleanedNote;
      else delete nextConfig.location_note;
    }
    if (body.sort_order !== undefined) {
      if (body.sort_order === null || body.sort_order === '') {
        nextConfig = { ...(nextConfig || baseConfig) };
        delete nextConfig.sort_order;
      } else {
        const ord = normalizeSortOrder(body.sort_order);
        if (ord === null) return bad('Sort Order Must Be A Valid Number');
        nextConfig = { ...(nextConfig || baseConfig), sort_order: ord };
      }
    }
    if (body.custom_slides !== undefined) {
      if (body.custom_slides === null) {
        nextConfig = { ...(nextConfig || baseConfig) };
        delete nextConfig.custom_slides;
      } else {
        const cleanedSlides = sanitizeDisplaySlides(body.custom_slides);
        if (!cleanedSlides.ok) return bad(cleanedSlides.error);
        nextConfig = { ...(nextConfig || baseConfig), custom_slides: cleanedSlides.slides };
      }
    }
    // A screen sent by hand while a time range is on holds until it ends.
    const schedOn = (nextConfig || baseConfig).tv_schedule && (nextConfig || baseConfig).tv_schedule.enabled !== false;
    if (schedOn && body.tv_schedule === undefined && (updates.display_mode !== undefined || updates.rotation_screens !== undefined)) {
      nextConfig = { ...(nextConfig || baseConfig), schedule_hold_at: new Date().toISOString() };
    }
    if (nextConfig) {
      if (!fitsTvConfig(nextConfig)) return bad('Invalid Display Config');
      updates.config = nextConfig;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Fields To Update' }
      });
    }

    const assignmentChanged = ['display_mode', 'clock_tournament_id', 'rotation_interval', 'rotation_screens']
      .some(key => key in updates && JSON.stringify(updates[key]) !== JSON.stringify(existing[key]))
      || (updates.config && JSON.stringify(updates.config.tv_schedule) !== JSON.stringify(existing.config?.tv_schedule));
    const locked = () => res.status(409).json({ success: false, error: {
      code: 'TV_LOCKED', message: 'A Manager Must Unlock This TV Before Changing Its Screen' } });
    if (assignmentChanged && existing.assignment_locked) return locked();
    updates.updated_at = nextUpdatedAt(existing.updated_at);

    let updateQuery = getSupabase()
      .from('commander_table_displays')
      .update(updates)
      .eq('device_id', deviceId)
      .eq('venue_id', existing.venue_id);
    if (expectedVersion !== undefined) updateQuery = updateQuery.eq('assignment_version', expectedVersion);
    if (expectedUpdatedAt) {
      updateQuery = updateQuery.eq('updated_at', existing.updated_at);
    }
    const { data: display, error } = await updateQuery
      .select()
      .maybeSingle();

    if (error) {
      if (error.code === 'PT409') return locked();
      console.warn('Update config DB error:', error.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Update Config' }
      });
    }

    if (!display) {
      if (expectedUpdatedAt || expectedVersion !== undefined) {
        const { data: freshRow, error: freshErr } = await getSupabase()
          .from('commander_table_displays')
          .select('updated_at')
          .eq('device_id', deviceId)
          .eq('venue_id', existing.venue_id)
          .maybeSingle();
        if (freshErr) console.warn('[displays/config] CAS readback failed:', freshErr.message || freshErr);
        return sendConcurrentModification(res, freshRow?.updated_at || null);
      }
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Display Not Found' }
      });
    }

    // Synchronize sibling room TVs when designating or clearing the Primary Audio TV
    // so only the designated TV plays chimes/voice alerts (zero echo across a TV wall).
    if (primaryAudioRequested || (isUnpairStick && wasPrimaryAudio)) {
      const { data: siblings, error: sibErr } = await getSupabase()
        .from('commander_table_displays')
        .select('device_id, device_type, config')
        .eq('venue_id', existing.venue_id)
        .neq('device_id', deviceId);

      if (sibErr) {
        console.warn('Load sibling displays for primary_audio sync error:', sibErr.message || sibErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Synchronize Room TV Audio' }
        });
      }

      const tvSiblings = (Array.isArray(siblings) ? siblings : []).filter((s) =>
        ['tv', 'monitor', 'projector'].includes(String(s.device_type || '').toLowerCase())
      );

      if (primaryAudioValue) {
        for (const sib of tvSiblings) {
          const sibCfg = sib.config && typeof sib.config === 'object' && !Array.isArray(sib.config) ? sib.config : {};
          const updatedSibCfg = { ...sibCfg, primary_audio: false, primary_audio_only: true };
          const { error: sibUpdErr } = await getSupabase()
            .from('commander_table_displays')
            .update({ config: updatedSibCfg })
            .eq('device_id', sib.device_id)
            .eq('venue_id', existing.venue_id);
          if (sibUpdErr) {
            console.warn('Update sibling primary_audio error:', sibUpdErr.message || sibUpdErr);
            return res.status(500).json({
              success: false,
              error: { code: 'SERVER_ERROR', message: 'Failed To Synchronize Room TV Audio' }
            });
          }
        }
      } else {
        const anotherPrimaryExists = tvSiblings.some((s) => s.config?.primary_audio === true);
        if (!anotherPrimaryExists) {
          for (const sib of tvSiblings) {
            if (sib.config?.primary_audio_only) {
              const sibCfg = sib.config && typeof sib.config === 'object' && !Array.isArray(sib.config) ? sib.config : {};
              const updatedSibCfg = { ...sibCfg, primary_audio_only: false };
              const { error: sibClearErr } = await getSupabase()
                .from('commander_table_displays')
                .update({ config: updatedSibCfg })
                .eq('device_id', sib.device_id)
                .eq('venue_id', existing.venue_id);
              if (sibClearErr) {
                console.warn('Clear sibling primary_audio_only error:', sibClearErr.message || sibClearErr);
                return res.status(500).json({
                  success: false,
                  error: { code: 'SERVER_ERROR', message: 'Failed To Synchronize Room TV Audio' }
                });
              }
            }
          }
          if (display.config?.primary_audio_only) {
            const selfCfg = { ...(display.config || {}), primary_audio: false, primary_audio_only: false };
            const { error: selfClearErr } = await getSupabase()
              .from('commander_table_displays')
              .update({ config: selfCfg })
              .eq('device_id', deviceId)
              .eq('venue_id', existing.venue_id);
            if (selfClearErr) {
              console.warn('Clear self primary_audio_only error:', selfClearErr.message || selfClearErr);
              return res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: 'Failed To Synchronize Room TV Audio' }
              });
            }
            display.config = selfCfg;
          }
        }
      }
    }

    if (isUnpairStick) {
      for (const pid of unpairIdsToRevoke) {
        try {
          const revoked = await revokeSingleDeviceCredential(getSupabase(), existing.venue_id, String(pid), {
            updatedBy: staff?.id || null,
          });
          if (revoked?.error) {
            console.warn('[displays/config] Failed to revoke unpaired TV credential:', revoked.error?.message || revoked.error);
          }
        } catch (revErr) {
          console.warn('[displays/config] TV unpair revoke warning:', revErr?.message || revErr);
        }
      }
      try {
        await logAction(
          { action: 'tv_unpaired_keep_settings', category: 'settings' },
          {
            venueId: existing.venue_id,
            staffId: staff?.id || null,
            targetType: 'commander_device',
            targetId: display.device_id,
            targetName: display.device_name || display.device_id,
            metadata: { kept_settings: true },
            req,
          }
        );
      } catch { /* non-fatal audit warning */ }
    }

    if (isHardRepair) {
      try {
        await logAction(
          { action: 'tv_hard_repair_requested', category: 'settings' },
          {
            venueId: existing.venue_id,
            staffId: staff?.id || null,
            targetType: 'commander_device',
            targetId: display.device_id,
            targetName: display.device_name || display.device_id,
            metadata: { hard_repair_nonce: display.config?.hard_repair_nonce || null },
            req,
          }
        );
      } catch { /* non-fatal audit warning */ }
    }
    if (isCloneFrom && clonedSourceId) {
      try {
        await logAction(
          { action: 'tv_settings_cloned', category: 'settings' },
          {
            venueId: existing.venue_id,
            staffId: staff?.id || null,
            targetType: 'commander_device',
            targetId: display.device_id,
            targetName: display.device_name || display.device_id,
            metadata: { source_device_id: clonedSourceId },
            req,
          }
        );
      } catch { /* non-fatal audit warning */ }
    }
    if (assignmentChanged || (updates.assignment_locked !== undefined && updates.assignment_locked !== existing.assignment_locked)) {
      const action = updates.assignment_locked === undefined ? 'tv_assignment_changed'
        : updates.assignment_locked ? 'tv_assignment_locked' : 'tv_assignment_unlocked';
      try {
        await logAction({ action, category: 'settings' }, {
          venueId: existing.venue_id, staffId: staff?.id || null, targetType: 'commander_device',
          targetId: display.device_id, targetName: display.device_name || display.device_id, req,
          metadata: { previous_mode: existing.display_mode, display_mode: display.display_mode, tournament_id: display.clock_tournament_id },
        });
      } catch (err) { console.warn('[displays/config] assignment audit failed', err?.message); }
    }
    if (updates.device_name !== undefined && updates.device_name !== existing.device_name) {
      try {
        await logAction(
          { action: 'tv_renamed', category: 'settings' },
          {
            venueId: existing.venue_id,
            staffId: staff?.id || null,
            targetType: 'commander_device',
            targetId: display.device_id,
            targetName: display.device_name || display.device_id,
            metadata: { previous_name: existing.device_name || '', new_name: display.device_name || '' },
            req,
          }
        );
      } catch { /* non-fatal audit warning */ }
    }

    return res.status(200).json({
      success: true,
      data: {
        display: {
          ...display,
          config: withoutReconnect(display.config),
        },
        ...(isUnpairStick ? { unpaired: true } : {}),
        ...(isCloneFrom && clonedSourceId ? { cloned_from: clonedSourceId } : {}),
      }
    });
  } catch (error) {
    console.warn('Update config error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Update Config' }
    });
  }
}

async function handleDelete(req, res, deviceId, staff) {
  try {
    // 2026-07-25 audit fix: the display must belong to the staff member's venue
    const { data: existing, error: loadError } = await getSupabase()
      .from('commander_table_displays')
      .select('id, venue_id, device_id, device_name, device_type, config')
      .eq('device_id', deviceId)
      .maybeSingle();

    if (loadError) {
      console.warn('Load display for delete error:', loadError.message || loadError);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Load Display' }
      });
    }

    if (!existing || isInternalPairingRow(existing)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Display Not Found' }
      });
    }
    if (denyCrossVenue(res, staff, existing, 'Display')) return;

    const { data: deletedRows, error } = await getSupabase()
      .from('commander_table_displays')
      .delete()
      .eq('device_id', deviceId)
      .eq('venue_id', existing.venue_id)
      .select('id, device_id');

    if (error) throw error;
    if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Display Not Found' }
      });
    }

    // Immediately revoke any pairing credential issued for this wall TV (both /commander/displays/pair
    // config.pairing_id and /tv deviceId-based pairing_id) so an unpaired screen loses API access.
    const cfgObj = existing.config && typeof existing.config === 'object' ? existing.config : null;
    const idsToRevoke = Array.from(new Set(
      [cfgObj?.pairing_id, String(deviceId || '')].filter((id) => id && extractPairingId(String(id)))
    ));
    for (const pid of idsToRevoke) {
      try {
        const revoked = await revokeSingleDeviceCredential(getSupabase(), existing.venue_id, String(pid), {
          updatedBy: staff?.id || null,
        });
        if (revoked?.error) {
          console.warn('[displays/config] Failed to revoke deleted TV credential:', revoked.error?.message || revoked.error);
        }
      } catch (revErr) {
        console.warn('[displays/config] TV credential revoke warning:', revErr?.message || revErr);
      }
    }

    // If the Primary Audio TV was deleted, clear primary_audio_only on sibling TVs so the room is never permanently muted.
    if (cfgObj?.primary_audio === true) {
      try {
        const { data: siblings, error: sibErr } = await getSupabase()
          .from('commander_table_displays')
          .select('id, config')
          .eq('venue_id', existing.venue_id);
        if (sibErr) {
          console.warn('[displays/config] Sibling TV lookup warning on primary delete:', sibErr.message || sibErr);
        } else {
          for (const sib of Array.isArray(siblings) ? siblings : []) {
            const sCfg = sib?.config && typeof sib.config === 'object' ? { ...sib.config } : null;
            if (!sCfg || sCfg.primary_audio_only !== true) continue;
            delete sCfg.primary_audio_only;
            const { error: sibUpdErr } = await getSupabase()
              .from('commander_table_displays')
              .update({ config: sCfg })
              .eq('id', sib.id);
            if (sibUpdErr) {
              console.warn('[displays/config] Clear sibling primary_audio_only warning:', sibUpdErr.message || sibUpdErr);
            }
          }
        }
      } catch (relErr) {
        console.warn('[displays/config] Release primary_audio_only warning:', relErr?.message || relErr);
      }
    }

    await pruneRemovedDevicesFromFleetSnapshot(getSupabase(), existing.venue_id, [existing.device_id], {
      updatedBy: staff?.id || null,
    });

    try {
      await logAction(
        { action: 'tv_deleted', category: 'settings' },
        {
          venueId: existing.venue_id,
          staffId: staff?.id || null,
          targetType: 'commander_device',
          targetId: existing.device_id,
          targetName: existing.device_name || existing.device_id,
          metadata: { revoked_ids: idsToRevoke.length },
          req,
        }
      );
    } catch { /* non-fatal audit warning */ }

    return res.status(200).json({
      success: true,
      data: { message: 'Display Removed', device_id: existing.device_id }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Delete display error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Remove Display' }
    });
  }
}
