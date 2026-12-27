/**
 * Floor Readiness Hardware & Connectivity Diagnostic API (Wave 2, 2026-12-12)
 * GET /api/commander/floor/readiness-check
 *
 * Protected via guardStaff (venue always taken from verified staff session).
 * Measures live Supabase query round-trip latency, verifies room status,
 * WebPush VAPID configuration, staff push subscription presence, and paired
 * table tablet heartbeat + unplugged low-battery (< 15%) health.
 *
 * Fail-closed: any Supabase query error returns HTTP 500 instead of reporting
 * green/empty health.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isWebPushConfigured } from '../../../src/lib/commander/webPushSender';
import { staffSubscriptions } from '../../../src/lib/commander/floorCallAlerts';
import {
  DEVICE_CREDENTIAL_TTL_MS,
  deviceRevocationStateOf,
  extractPairingId,
  isDeviceCredentialRevoked,
  parseHeartbeatDeviceId,
} from '../../../src/lib/commander/deviceCredential';
import { isInternalPairingRow } from '../../../src/lib/commander/tvPairing';

export const OFFLINE_THRESHOLD_MS = 5 * 60 * 1000;
export const LOW_BATTERY_PCT_THRESHOLD = 15;
export const DB_WARN_LATENCY_MS = 500;
export const DB_ERROR_LATENCY_MS = 2000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/readiness-check');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseBatteryPct(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const raw = obj.battery_pct ?? obj.battery_level ?? obj.battery ?? null;
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n > 0 && n <= 1 && obj.battery_pct === undefined && obj.battery_level !== undefined) {
    return Math.round(n * 100);
  }
  return Math.min(100, Math.round(n));
}

function parseBatteryCharging(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const raw = obj.battery_charging ?? obj.is_charging ?? obj.charging;
  if (typeof raw === 'boolean') return raw;
  return null;
}

function collectTcPairedDevices(tcConfig) {
  const out = [];
  if (!tcConfig || typeof tcConfig !== 'object') return out;
  for (const key of ['paired_devices', 'table_devices']) {
    const raw = tcConfig[key];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (item && typeof item === 'object' && item.status !== 'revoked') out.push(item);
      }
    } else if (raw && typeof raw === 'object') {
      for (const [entryKey, val] of Object.entries(raw)) {
        if (val && typeof val === 'object' && val.status !== 'revoked') {
          out.push({ table_number: Number(entryKey) || val.table_number, ...val });
        }
      }
    }
  }
  return out;
}

export function evaluateTabletFleet({
  venueId,
  settingsRow,
  displayRows,
  now = Date.now(),
}) {
  const tcConfig = settingsRow?.desk_customization?.tc_config && typeof settingsRow.desk_customization.tc_config === 'object'
    ? settingsRow.desk_customization.tc_config
    : {};
  const revocationState = deviceRevocationStateOf(settingsRow, now);
  const pings = tcConfig.tablet_pings && typeof tcConfig.tablet_pings === 'object' ? tcConfig.tablet_pings : {};

  // Index tc_config paired/table devices by pairing_id or table_number for telemetry enrichment
  const tcEntries = collectTcPairedDevices(tcConfig);
  const tcByPairing = new Map();
  const tcByTable = new Map();
  for (const entry of tcEntries) {
    const pid = entry.pairing_id || extractPairingId(entry.device_id);
    if (pid) tcByPairing.set(pid, entry);
    const tNum = Number(entry.table_number);
    if (Number.isInteger(tNum) && tNum >= 1) tcByTable.set(tNum, entry);
  }

  const byKey = new Map();

  // 1. Active non-revoked display heartbeat rows
  for (const row of Array.isArray(displayRows) ? displayRows : []) {
    if (isInternalPairingRow(row)) continue;
    const hb = parseHeartbeatDeviceId(row?.device_id);
    if (!hb) continue;
    if (hb.issued_at <= 0 || now - hb.issued_at > DEVICE_CREDENTIAL_TTL_MS) continue;
    const credLike = {
      kind: 'tablet',
      venue_id: String(venueId),
      table_number: hb.table_number,
      version: hb.version,
      issued_at: hb.issued_at,
      pairing_id: hb.pairing_id,
    };
    if (isDeviceCredentialRevoked(credLike, revocationState, now).revoked) continue;

    const tcMatch = tcByPairing.get(hb.pairing_id) || tcByTable.get(hb.table_number) || null;
    const cfg = row.config && typeof row.config === 'object' ? row.config : {};
    const batteryPct = parseBatteryPct(cfg) ?? parseBatteryPct(cfg.telemetry) ?? parseBatteryPct(tcMatch);
    const batteryCharging = parseBatteryCharging(cfg) ?? parseBatteryCharging(cfg.telemetry) ?? parseBatteryCharging(tcMatch);
    const lastSeenMs = row.last_heartbeat ? Date.parse(row.last_heartbeat) : NaN;
    const staleMs = Number.isFinite(lastSeenMs) ? Math.max(0, now - lastSeenMs) : null;
    const isOnline = staleMs !== null && staleMs <= OFFLINE_THRESHOLD_MS;
    const lowBattery = batteryPct !== null && batteryPct <= LOW_BATTERY_PCT_THRESHOLD && batteryCharging !== true;
    const rawCamPerm = cfg.telemetry?.camera_permission ?? cfg.camera_permission ?? null;
    const cameraPermission = typeof rawCamPerm === 'string' && rawCamPerm.trim() ? rawCamPerm.trim().toLowerCase() : null;
    const cameraDenied = cameraPermission === 'denied' || cameraPermission === 'unavailable';
    const camMetrics = cfg.telemetry?.camera_metrics && typeof cfg.telemetry.camera_metrics === 'object' ? cfg.telemetry.camera_metrics : null;
    const slowCamera = Boolean(camMetrics && ((typeof camMetrics.avg_decode_ms === 'number' && camMetrics.avg_decode_ms > 900) || (typeof camMetrics.error_count === 'number' && camMetrics.error_count >= 3)));
    const pingRec = pings[String(hb.table_number)] || null;

    byKey.set(hb.pairing_id, {
      device_id: row.device_id,
      pairing_id: hb.pairing_id,
      pairing_label: hb.pairing_id.slice(-8).toUpperCase(),
      table_number: hb.table_number,
      device_name: row.device_name || `Table ${hb.table_number} Tablet`,
      is_online: isOnline,
      last_heartbeat: row.last_heartbeat || null,
      stale_ms: staleMs,
      battery_pct: batteryPct,
      battery_charging: batteryCharging,
      low_battery: lowBattery,
      camera_permission: cameraPermission,
      camera_denied: cameraDenied,
      ...(camMetrics ? { camera_metrics: camMetrics } : {}),
      slow_camera: slowCamera,
      ping_requested_at: pingRec?.ping_requested_at || null,
    });
  }

  // 2. Include tc_config paired_devices that have not yet sent a display heartbeat (or hold battery metadata)
  for (const entry of tcEntries) {
    const pid = entry.pairing_id || extractPairingId(entry.device_id);
    const hb = parseHeartbeatDeviceId(entry.device_id);
    const tNum = Number(entry.table_number ?? hb?.table_number);
    if (!pid || !Number.isInteger(tNum) || tNum < 1) continue;
    if (byKey.has(pid)) continue;
    const issuedMs = hb?.issued_at || (entry.issued_at ? Date.parse(entry.issued_at) : now);
    if (!Number.isFinite(issuedMs) || now - issuedMs > DEVICE_CREDENTIAL_TTL_MS) continue;
    const credLike = {
      kind: 'tablet',
      venue_id: String(venueId),
      table_number: tNum,
      version: hb?.version ?? revocationState.version,
      issued_at: issuedMs,
      pairing_id: pid,
    };
    if (isDeviceCredentialRevoked(credLike, revocationState, now).revoked) continue;

    const batteryPct = parseBatteryPct(entry);
    const batteryCharging = parseBatteryCharging(entry);
    const rawCamPerm = entry.telemetry?.camera_permission ?? entry.camera_permission ?? null;
    const cameraPermission = typeof rawCamPerm === 'string' && rawCamPerm.trim() ? rawCamPerm.trim().toLowerCase() : null;
    const cameraDenied = cameraPermission === 'denied' || cameraPermission === 'unavailable';
    const camMetrics = entry.telemetry?.camera_metrics && typeof entry.telemetry.camera_metrics === 'object' ? entry.telemetry.camera_metrics : null;
    const slowCamera = Boolean(camMetrics && ((typeof camMetrics.avg_decode_ms === 'number' && camMetrics.avg_decode_ms > 900) || (typeof camMetrics.error_count === 'number' && camMetrics.error_count >= 3)));
    const lastSeenMs = entry.last_heartbeat ? Date.parse(entry.last_heartbeat) : NaN;
    const staleMs = Number.isFinite(lastSeenMs) ? Math.max(0, now - lastSeenMs) : null;
    const isOnline = staleMs !== null && staleMs <= OFFLINE_THRESHOLD_MS;
    const lowBattery = batteryPct !== null && batteryPct <= LOW_BATTERY_PCT_THRESHOLD && batteryCharging !== true;
    const pingRec = pings[String(tNum)] || null;

    byKey.set(pid, {
      device_id: entry.device_id || pid,
      pairing_id: pid,
      pairing_label: pid.slice(-8).toUpperCase(),
      table_number: tNum,
      device_name: entry.device_name || `Table ${tNum} Tablet`,
      is_online: isOnline,
      last_heartbeat: entry.last_heartbeat || null,
      stale_ms: staleMs,
      battery_pct: batteryPct,
      battery_charging: batteryCharging,
      low_battery: lowBattery,
      camera_permission: cameraPermission,
      camera_denied: cameraDenied,
      ...(camMetrics ? { camera_metrics: camMetrics } : {}),
      slow_camera: slowCamera,
      ping_requested_at: pingRec?.ping_requested_at || null,
    });
  }

  const details = [...byKey.values()].sort((a, b) => a.table_number - b.table_number || a.pairing_label.localeCompare(b.pairing_label));
  const totalPaired = details.length;
  const online = details.filter((d) => d.is_online).length;
  const offline = totalPaired - online;
  const lowBattery = details.filter((d) => d.low_battery).length;
  const cameraDeniedCount = details.filter((d) => d.camera_denied).length;
  const slowCameraCount = details.filter((d) => d.slow_camera).length;

  return {
    total_paired: totalPaired,
    online,
    offline,
    low_battery: lowBattery,
    camera_denied: cameraDeniedCount,
    slow_camera: slowCameraCount,
    details,
  };
}

export function computeOverallStatus({ dbLatencyMs, webpushConfigured, staffHasPush, roomOpen, tablets }) {
  if (dbLatencyMs > DB_ERROR_LATENCY_MS) return 'error';
  if (tablets.total_paired > 0 && tablets.online === 0) return 'error';
  if (
    dbLatencyMs > DB_WARN_LATENCY_MS
    || !webpushConfigured
    || !staffHasPush
    || !roomOpen
    || tablets.offline > 0
    || tablets.low_battery > 0
    || tablets.camera_denied > 0
    || tablets.slow_camera > 0
  ) {
    return 'warn';
  }
  return 'ready';
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        ok: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const venueId = staff.venue_id;
    if (venueId === undefined || venueId === null || venueId === '') {
      return res.status(400).json({
        success: false,
        ok: false,
        error: { code: 'MISSING_VENUE', message: 'Venue Context Is Required' },
      });
    }
    if (req.query?.venue_id !== undefined && req.query.venue_id !== '') {
      if (denyCrossVenue(res, staff, { venue_id: req.query.venue_id }, 'Floor Readiness')) return;
    }

    const sb = getSupabase();
    const probeStartedAt = Date.now();
    const [settingsRes, displaysRes, pushTableRes] = await Promise.all([
      sb
        .from('commander_venue_settings')
        .select('venue_id, room_open, desk_customization, lan_print_bridge_secret_hash, updated_at')
        .eq('venue_id', venueId)
        .maybeSingle(),
      sb
        .from('commander_table_displays')
        .select('device_id, device_name, device_type, is_online, last_heartbeat, config, reported_at')
        .eq('venue_id', venueId)
        .eq('device_type', 'tablet')
        .order('last_heartbeat', { ascending: false })
        .limit(500),
      sb
        .from('commander_push_subscriptions')
        .select('id, user_id, venue_id, endpoint, is_active')
        .eq('venue_id', venueId)
        .eq('is_active', true)
        .limit(200),
    ]);
    const dbLatencyMs = Math.max(0, Date.now() - probeStartedAt);

    if (settingsRes.error) {
      console.error('[floor/readiness-check] settings read failed:', settingsRes.error.message || settingsRes.error);
      return res.status(500).json({
        success: false,
        ok: false,
        error: { code: 'DB_ERROR', message: 'Could Not Load Room Settings For Readiness Check' },
      });
    }
    if (displaysRes.error) {
      console.error('[floor/readiness-check] displays read failed:', displaysRes.error.message || displaysRes.error);
      return res.status(500).json({
        success: false,
        ok: false,
        error: { code: 'DB_ERROR', message: 'Could Not Load Tablet Status For Readiness Check' },
      });
    }
    if (pushTableRes.error) {
      console.error('[floor/readiness-check] push subscriptions read failed:', pushTableRes.error.message || pushTableRes.error);
      return res.status(500).json({
        success: false,
        ok: false,
        error: { code: 'DB_ERROR', message: 'Could Not Check Staff Push Subscriptions' },
      });
    }

    const now = Date.now();
    const settingsRow = settingsRes.data || null;
    const roomOpen = settingsRow ? settingsRow.room_open !== false : false;
    const webpushConfigured = isWebPushConfigured(process.env);

    // Staff push presence: check BOTH tc_config.push_subscriptions (scope === 'floor_staff')
    // and active commander_push_subscriptions rows for this venue.
    const tcStaffSubs = staffSubscriptions(settingsRow);
    const activeTablePushRows = Array.isArray(pushTableRes.data) ? pushTableRes.data : [];
    const callerIds = new Set(
      [staff.id, staff.user_id, staff.linked_user_id].filter(Boolean).map(String)
    );
    const callerHasPush = tcStaffSubs.some((s) => callerIds.has(String(s.staff_id)))
      || activeTablePushRows.some((r) => callerIds.has(String(r.user_id)));
    const staffPushCount = tcStaffSubs.length + activeTablePushRows.length;
    const staffHasPush = Boolean(callerHasPush || staffPushCount > 0);

    const tablets = evaluateTabletFleet({
      venueId,
      settingsRow,
      displayRows: displaysRes.data || [],
      now,
    });

    const overall = computeOverallStatus({
      dbLatencyMs,
      webpushConfigured,
      staffHasPush,
      roomOpen,
      tablets,
    });

    const savedVlanPrinters = settingsRow?.desk_customization?.pos_print_settings?.savedVlanPrinters;
    const lanPrintBridge = {
      pairing_configured: Boolean(settingsRow?.lan_print_bridge_secret_hash),
      daemon_url: 'http://127.0.0.1:18100',
      download_path: '/downloads/commander-lan-print-bridge.mjs',
      saved_lan_printers_count: Array.isArray(savedVlanPrinters) ? savedVlanPrinters.length : 0,
      burn_in_checklist_path: 'docs/runbooks/first-room-device-checklist.md',
    };

    const payload = {
      ok: true,
      checked_at: new Date(now).toISOString(),
      venue_id: venueId,
      room_open: roomOpen,
      db_latency_ms: dbLatencyMs,
      webpush_configured: webpushConfigured,
      staff_has_push: staffHasPush,
      caller_has_push: callerHasPush,
      staff_push_count: staffPushCount,
      lan_print_bridge: lanPrintBridge,
      tablets,
      overall,
    };

    return res.status(200).json({
      success: true,
      ...payload,
      data: payload,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[floor/readiness-check] unexpected error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        ok: false,
        error: { code: 'SERVER_ERROR', message: 'Floor Readiness Check Failed' },
      });
    }
  }
}
