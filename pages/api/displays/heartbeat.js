/**
 * Tablet Heartbeat API
 * POST /api/commander/displays/heartbeat
 *
 * Tablets ping this every 30s so the admin knows which are online.
 * 2026-07-25 audit fix: no longer auto-registers devices. Registration
 * happens via the authenticated displays API; this endpoint only updates
 * existing rows.
 * 2026-12-08: requires a staff session or a paired floor device credential
 * (src/lib/commander/deviceCredential.js); the room is the caller's.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { resolveFloorCaller, renewTvHeartbeatCredential } from '../../../src/lib/commander/deviceCredential';
import { ensureReconnectKey } from '../../../src/lib/commander/tvReconnect';
import { isSameVenue } from '../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

import { DISPLAY_SCREENS } from '../../../src/lib/commander/displayRegistration';
import { sanitizeTvTelemetry } from '../../../src/lib/commander/displayPrefs';
import { mergeReceiver } from '../../../src/lib/commander/tvReceiver';
import { updateUptimeTelemetry } from '../../../src/lib/commander/tvLiveProof';
import { recordHeartbeatImpressions } from '../../../src/lib/commander/tvHeartbeatImpressions';
import { sanitizeSlideImpressions } from '../../../src/lib/commander/tvSlides';
import { isInternalPairingRow } from '../../../src/lib/commander/tvPairing';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('displays/heartbeat');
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
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      // 2026-12-08 (wave 2): this write was open to anyone. The device id of a
      // table tablet is `tablet-<room>-table-<n>`, so a stranger could mark any
      // room's tablets and TVs online. A heartbeat is now accepted only from a
      // signed-in staff session or a paired floor device, and the room is the
      // caller's, never the request's.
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
      const venue_id = caller.venue_id;

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { table_number, device_id: rawDeviceId, venue_id: bodyVenueId } = body;

      if (!table_number && !rawDeviceId) {
          return res.status(400).json({ success: false, error: 'Table Number Or Device ID Is Required' });
      }
      if (bodyVenueId !== undefined && bodyVenueId !== null && bodyVenueId !== ''
          && !isSameVenue({ venue_id }, { venue_id: bodyVenueId })) {
          return res.status(403).json({
              success: false,
              error: { code: 'WRONG_VENUE', message: 'Display Belongs To A Different Venue' }
          });
      }

      let deviceId = '';
      if (rawDeviceId && typeof rawDeviceId === 'string' && rawDeviceId.trim().length > 0 && rawDeviceId.trim().length <= 128) {
          deviceId = rawDeviceId.trim();
      } else {
          // 2026-07-25 audit fix: table_number must be a small positive integer
          const tableNum = Number(table_number);
          if (!Number.isInteger(tableNum) || tableNum < 1 || tableNum > 999) {
              return res.status(400).json({ success: false, error: 'Table Number Must Be A Positive Integer' });
          }
          // Deterministic device_id from venue + table (matches registration)
          deviceId = `tablet-${venue_id}-table-${tableNum}`;
      }

      if (isInternalPairingRow({ device_id: deviceId })) {
          return res.status(404).json({ success: false, error: 'Device Not Registered' });
      }

      // A table tablet or paired wall TV credential is bound to itself only.
      if (caller.kind === 'device' && caller.device.kind === 'tablet'
          && deviceId !== `tablet-${venue_id}-table-${caller.device.table_number}`) {
          return res.status(403).json({
              success: false,
              error: { code: 'WRONG_DEVICE', message: 'This Device Can Only Report Itself' }
          });
      }
      // A paired TV credential is bound to one display device_id: it reports itself only.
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
              error: { code: 'WRONG_DEVICE', message: 'This Wall TV Can Only Report Itself' }
          });
      }

      try {
          const now = new Date().toISOString();

          const observation = {};
          if (body.screen_ready !== false && body.screen !== undefined) {
              if (!DISPLAY_SCREENS.includes(body.screen)) return res.status(400).json({ success: false, error: 'Invalid Display Screen' });
              const eventId = body.tournament_id ?? null;
              if (eventId !== null) {
                  if (!['clock', 'live_clock', 'combined', 'stream_overlay'].includes(body.screen) || typeof eventId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(eventId)) {
                      return res.status(400).json({ success: false, error: 'Invalid Clock Event' });
                  }
                  const { data: event, error } = await getSupabase().from('commander_tournaments')
                      .select('id').eq('id', eventId).eq('venue_id', venue_id).maybeSingle();
                  if (error) throw error;
                  if (!event) return res.status(400).json({ success: false, error: 'Invalid Clock Event' });
              }
              observation.reported_screen = body.screen;
              observation.reported_tournament_id = eventId;
              observation.reported_at = now;
          }

          const { api_p95_ms } = body;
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
              voice_pa_enabled: body.voice_pa_enabled,
              announcer_voice: body.announcer_voice,
              frame_gap_ms: body.frame_gap_ms,
              motion: body.motion,
              gpu: body.gpu,
              last_announcement_at: body.last_announcement_at,
              fullscreen_recovery_required: body.fullscreen_recovery_required,
              data_age_sec: body.data_age_sec,
              last_error_code: body.last_error_code,
              last_error_at: body.last_error_at,
              fps: body.fps,
              heap_mb: body.heap_mb,
              ws_reconnects: body.ws_reconnects,
              api_p95_ms,
              health_status: body.health_status,
              lan_ip: body.lan_ip,
              wifi_rssi: body.wifi_rssi,
              native_app_version: body.native_app_version,
              hdmi_connected: body.hdmi_connected,
              render_crashes: body.render_crashes,
              clock_drift_ms: body.clock_drift_ms,
          }, now);
          const impressionDelta = sanitizeSlideImpressions(body.slide_impressions);

          // Optional read of existing telemetry + last_heartbeat so Wave B 7-day rolling
          // uptime buckets & degraded_reason merge cleanly before the atomic RPC writes
          // config.telemetry via jsonb_set (preserving staff config keys & CAS updated_at).
          let prevTele = {};
          let prevHeartbeatIso = null;
          try {
              const { data: prevRow, error: prevErr } = await getSupabase()
                  .from('commander_table_displays')
                  .select('config, last_heartbeat')
                  .eq('device_id', deviceId)
                  .eq('venue_id', venue_id)
                  .maybeSingle();
              if (prevErr) {
                  console.warn('[displays/heartbeat] previous telemetry read warning:', prevErr.message || prevErr);
              } else if (prevRow) {
                  prevTele = prevRow.config?.telemetry && typeof prevRow.config.telemetry === 'object'
                      ? prevRow.config.telemetry
                      : {};
                  prevHeartbeatIso = prevRow.last_heartbeat || prevTele.reported_at || null;
              }
          } catch { /* non-fatal; authoritative existence & error handling lives in RPC */ }

          const uptimePatch = updateUptimeTelemetry(prevTele, {
              nowMs: Date.parse(now) || Date.now(),
              lastHeartbeatIso: prevHeartbeatIso,
              degradedReason: body.degraded_reason,
              rttMs: body.rtt_ms,
              downlinkMbps: body.downlink_mbps,
              effectiveType: body.effective_type,
              deviceMemoryGb: body.device_memory_gb,
          });
          const mergedTelemetry = {
              ...prevTele,
              ...(telemetry || {}),
              ...uptimePatch,
              reported_at: now,
          };
          if (body.screen_ready === false) {
            mergedTelemetry.screen_ready = false;
            delete mergedTelemetry.rendered_screen;
            delete mergedTelemetry.screen;
          } else if (observation.reported_screen) {
            mergedTelemetry.screen_ready = true;
          }
          mergeReceiver(mergedTelemetry, body.receiver, now, prevHeartbeatIso);
          if (!uptimePatch.degraded_reason) {
              delete mergedTelemetry.degraded_reason;
          }

          // Single atomic DB RPC merges config.telemetry via jsonb_set without
          // clobbering concurrent staff config edits and without bumping updated_at.
          // Unregistered devices return { found: false } -> HTTP 404.
          // A paired TV keeps a reconnect key so lost browser storage never unpairs it (tvReconnect.js).
          const boundTvId = caller.kind === 'device' && caller.device.table_number == null
            ? (caller.device.kind === 'tv' ? caller.device.device_id : (caller.device.kind === 'kiosk' && String(caller.device.pairing_id || '').startsWith('tv-') ? caller.device.pairing_id : null))
            : null;
          const setReconnectCookie = boundTvId === deviceId
            ? ensureReconnectKey(req, { deviceId, venueId: venue_id, telemetry: mergedTelemetry, now: Date.parse(now) || Date.now() })
            : null;
          const { data: rpcData, error } = await getSupabase().rpc('fn_commander_display_heartbeat_telemetry', {
              p_venue_id: Number(venue_id),
              p_device_id: deviceId,
              p_telemetry: mergedTelemetry,
              p_reported_screen: observation.reported_screen ?? null,
              p_reported_tournament_id: observation.reported_tournament_id ?? null,
              p_now: now,
          });

          if (error) {
              // 2026-07-25 audit fix: surface update errors instead of swallowing
              console.warn('Heartbeat update error:', error.message);
              return res.status(500).json({ success: false, error: 'Failed To Record Heartbeat' });
          }

          if (!rpcData || rpcData.found === false) {
              return res.status(404).json({ success: false, error: 'Device Not Registered' });
          }
          if (setReconnectCookie) setReconnectCookie(res);

          const baseCfg = rpcData.config && typeof rpcData.config === 'object' && !Array.isArray(rpcData.config)
              ? rpcData.config
              : {};
          const reloadRequestedAt = typeof rpcData.reload_requested_at === 'string' && rpcData.reload_requested_at.trim()
              ? rpcData.reload_requested_at.trim()
              : (typeof baseCfg.reload_requested_at === 'string' && baseCfg.reload_requested_at.trim()
                  ? baseCfg.reload_requested_at.trim()
                  : (Number.isFinite(Number(baseCfg.force_reload_nonce)) && Number(baseCfg.force_reload_nonce) > 0
                      ? new Date(Number(baseCfg.force_reload_nonce)).toISOString()
                      : null));

          // Phase C/F Proof-of-Play sponsor slide impressions merge (totals + up to 60 daily buckets).
          const impressionsSaved = impressionDelta
            ? await recordHeartbeatImpressions(getSupabase(), rpcData, impressionDelta, body.impression_batch, now)
            : false;
          const credentialRenewal = await renewTvHeartbeatCredential(req, caller, deviceId, getSupabase());
          const reloadDelayMs = Number.isFinite(Number(baseCfg.reload_delay_ms))
              ? Math.max(0, Math.min(120000, Math.round(Number(baseCfg.reload_delay_ms))))
              : 0;
          return res.status(200).json({
              success: true,
              ...(impressionDelta ? { impressions_saved: impressionsSaved } : {}),
            ...(credentialRenewal ? { credential_renewal: credentialRenewal } : {}),
              timestamp: now,
              server_now_ms: Date.now(),
              reload_requested_at: reloadRequestedAt,
              ...(reloadDelayMs > 0 ? { reload_delay_ms: reloadDelayMs } : {}),
          });

      } catch (err) {
          try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
          console.error('[displays/heartbeat] Heartbeat error:', err);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
