/**
 * Display Heartbeat API
 * POST /api/commander/displays/:deviceId/heartbeat
 *
 * 2026-07-28 audit fix: brought in line with the already-hardened sibling
 * pages/api/displays/heartbeat.js. This endpoint is unauthenticated, so it now
 * scopes the row match by venue, bounds and validates its inputs, and returns
 * only { success, timestamp }. It previously handed the display's display_mode,
 * rotation_screens, rotation_interval and full `config` jsonb to ANY caller who
 * could guess or read a device_id. It has never created rows, and still does not.
 * 2026-12-08: requires a staff session or a paired floor device credential.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { resolveFloorCaller, renewTvHeartbeatCredential } from '../../../../src/lib/commander/deviceCredential';
import { isSameVenue } from '../../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { sanitizeTvTelemetry } from '../../../../src/lib/commander/displayPrefs';
import { sanitizeSlideImpressions, mergeSlideImpressions } from '../../../../src/lib/commander/tvSlides';
import { isInternalPairingRow } from '../../../../src/lib/commander/tvPairing';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('displays/[deviceId]/heartbeat');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' }
      });
    }

    const { deviceId } = req.query;
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    const { venue_id } = body;

    // 2026-07-28 audit fix: bound and validate every input.
    if (!deviceId || typeof deviceId !== 'string' || deviceId.length > 128) {
      return res.status(400).json({
        success: false,
        error: { code: 'BAD_REQUEST', message: 'Device ID Is Required' }
      });
    }

    // 2026-12-08 (wave 2): the route was open to anyone who could guess a
    // device id (`tablet-<room>-table-<n>`). It now needs a signed-in staff
    // session or a paired floor device, and the room is the caller's.
    const caller = await resolveFloorCaller(req, getSupabase);
    if (caller.kind === 'error') {
      return res.status(caller.error.status).json({ success: false, error: caller.error });
    }
    if (caller.kind !== 'staff' && caller.kind !== 'device') {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'A Staff Session Or A Paired Device Is Required' }
      });
    }
    if (isInternalPairingRow({ device_id: deviceId })) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Display Not Registered' }
      });
    }
    const venueId = caller.venue_id;
    if (venue_id !== undefined && venue_id !== null && venue_id !== ''
        && !isSameVenue({ venue_id: venueId }, { venue_id })) {
      return res.status(403).json({
        success: false,
        error: { code: 'WRONG_VENUE', message: 'Display Belongs To A Different Venue' }
      });
    }
    if (caller.kind === 'device' && caller.device.kind === 'tablet'
        && deviceId !== `tablet-${venueId}-table-${caller.device.table_number}`) {
      return res.status(403).json({
        success: false,
        error: { code: 'WRONG_DEVICE', message: 'This Device Can Only Report Itself' }
      });
    }
    if (caller.kind === 'device' && caller.device.kind === 'tv'
        && deviceId !== caller.device.device_id) {
      return res.status(403).json({
        success: false,
        error: { code: 'WRONG_DEVICE', message: 'This Device Can Only Report Itself' }
      });
    }
    if (caller.kind === 'device' && caller.device.kind === 'kiosk'
        && typeof caller.device.pairing_id === 'string'
        && caller.device.pairing_id.startsWith('tv-')
        && deviceId !== caller.device.pairing_id) {
      return res.status(403).json({
        success: false,
        error: { code: 'WRONG_DEVICE', message: 'This Device Can Only Report Itself' }
      });
    }

    try {
      // Update heartbeat. UPDATE only - never creates rows - and scoped to the
      // caller's venue so a device_id cannot be used against another club's row.
      const now = new Date().toISOString();
      const telemetry = sanitizeTvTelemetry({
        app_version: body.app_version,
        build_sha: body.build_sha,
        viewport: body.viewport,
        orientation: body.orientation,
        screen: body.screen,
        rendered_screen: body.rendered_screen,
        is_fullscreen: body.is_fullscreen,
        wake_lock: body.wake_lock,
        stage_scale: body.stage_scale,
        rotation_deg: body.rotation_deg,
        overscan_pct: body.overscan_pct,
        text_scale: body.text_scale,
        is_fire_tv: body.is_fire_tv,
        audio_unlocked: body.audio_unlocked,
        fullscreen_recovery_required: body.fullscreen_recovery_required,
        data_age_sec: body.data_age_sec,
        last_error_code: body.last_error_code,
        last_error_at: body.last_error_at,
        lan_ip: body.lan_ip,
        wifi_rssi: body.wifi_rssi,
        native_app_version: body.native_app_version,
      }, now);
      const impressionDelta = sanitizeSlideImpressions(body.slide_impressions);

      const { data: currentRow, error: readErr } = await getSupabase()
        .from('commander_table_displays')
        .select('id, config')
        .eq('device_id', deviceId)
        .eq('venue_id', venueId)
        .maybeSingle();
      if (readErr) {
        console.warn('Device heartbeat config read error:', readErr.message || readErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Heartbeat Failed' }
        });
      }
      if (!currentRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Display Not Registered' }
        });
      }

      const baseCfg = currentRow.config && typeof currentRow.config === 'object' && !Array.isArray(currentRow.config)
        ? currentRow.config
        : {};
      const reloadRequestedAt = typeof baseCfg.reload_requested_at === 'string' && baseCfg.reload_requested_at.trim()
        ? baseCfg.reload_requested_at.trim()
        : (Number.isFinite(Number(baseCfg.force_reload_nonce)) && Number(baseCfg.force_reload_nonce) > 0
            ? new Date(Number(baseCfg.force_reload_nonce)).toISOString()
            : null);
      const reloadDelayMs = Number.isFinite(Number(baseCfg.reload_delay_ms))
        ? Math.max(0, Math.min(120000, Math.round(Number(baseCfg.reload_delay_ms))))
        : 0;

      let configPatch = {};
      if (telemetry || impressionDelta) {
        const nextCfg = {
          ...baseCfg,
          ...(telemetry ? { telemetry } : {}),
          ...(impressionDelta ? { slide_impressions: mergeSlideImpressions(baseCfg.slide_impressions, impressionDelta) } : {}),
        };
        if (JSON.stringify(nextCfg).length <= 6000) {
          configPatch = { config: nextCfg };
        }
      }

      const { data: display, error } = await getSupabase()
        .from('commander_table_displays')
        .update({
          is_online: true,
          last_heartbeat: now,
          ...configPatch,
        })
        .eq('device_id', deviceId)
        .eq('venue_id', venueId)
        .select('id')
        .maybeSingle();

      if (error) {
        console.warn('Device heartbeat update error:', error.message || error);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Heartbeat Failed' }
        });
      }
      if (!display) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Display Not Registered' }
        });
      }

      // Minimum the screen needs - no config, no rotation settings.
      const credentialRenewal = await renewTvHeartbeatCredential(req, caller, deviceId, getSupabase());
      return res.status(200).json({
        success: true,
        ...(credentialRenewal ? { credential_renewal: credentialRenewal } : {}),
        timestamp: now,
        server_now_ms: Date.now(),
        reload_requested_at: reloadRequestedAt,
        ...(reloadDelayMs > 0 ? { reload_delay_ms: reloadDelayMs } : {}),
      });
    } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
      console.error('[displays/deviceId/heartbeat] Heartbeat error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Heartbeat Failed' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
