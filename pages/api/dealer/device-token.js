/**
 * Floor Device Credential API (2026-12-08; Wave 2 fleet controls 2026-12-12; Wave 4 telemetry & fleet ops)
 * GET    /api/commander/dealer/device-token  - list paired devices with hardware telemetry & health flags (staff)
 * POST   /api/commander/dealer/device-token  - pair a table tablet/kiosk, record device heartbeat telemetry,
 *                                              issue fleet pairing QR sheet, or set fleet power mode
 * DELETE /api/commander/dealer/device-token  - revoke one device_id, one table_number, or every device of the room
 * PATCH  /api/commander/dealer/device-token  - ping a table tablet, reassign a tablet, heartbeat, or fleet power mode
 *
 * POST body:
 *   - default: { kind?: 'tablet' | 'kiosk', table_number?: number } (any signed-in staff)
 *   - { action: 'heartbeat', telemetry?: { battery_pct, battery_charging, wake_lock, camera_permission, sync_mode, app_version } } (paired device)
 *   - { action: 'fleet_pairing_sheet', venue_id?, table_numbers?: number[] } (owner/manager/admin/dualrate/floor)
 *   - { action: 'redeem_pairing_code', pairing_code: string, table_number?: number } (signed 15-min pairing code)
 *   - { action: 'fleet_power_mode', venue_id?, mode: 'dim' | 'wake', table_numbers?: number[] } (owner/manager/admin/dualrate/floor)
 * DELETE (owner / manager / admin only):
 *   - query/body { device_id }     -> revokes ONLY that pairing ID (tc_config.revoked_device_ids)
 *   - query/body { table_number }  -> revokes ONLY that table's tablets (tc_config.revoked_table_versions)
 *   - neither                      -> room-wide raiseDeviceCredentialVersion (existing behavior)
 * PATCH (owner / manager / admin / dualrate / floor; or paired device for heartbeat):
 *   - { action: 'ping', table_number, device_id? }
 *   - { action: 'reassign', device_id?, from_table?, to_table }
 *   - { action: 'fleet_power_mode', mode: 'dim' | 'wake', table_numbers?: number[] }
 *
 * See src/lib/commander/deviceCredential.js for the credential itself.
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { enforceVenueFloorPermission } from '../../../src/lib/commander/floorPermissions';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import { patchDeskKeyIfUnchanged, setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import {
  DEVICE_CREDENTIAL_HEADER,
  DEVICE_CREDENTIAL_TTL_MS,
  PAIRING_CODE_TTL_SECONDS,
  PAIRING_CODE_TTL_MS,
  extractPairingId,
  parseHeartbeatDeviceId,
  signDeviceCredential,
  signPairingCode,
  verifyPairingCode,
  parseDeviceCredential,
  isDeviceCredentialRevoked,
  readDeviceRevocationState,
  raiseDeviceCredentialVersion,
  revokeTableDeviceCredentials,
  revokeSingleDeviceCredential,
} from '../../../src/lib/commander/deviceCredential';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  broadcastTableSync,
} from '../../../src/lib/commander/tableTabletAuth';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { reconcileDealerDownsAndShifts } from '../../../src/lib/commander/dealerReconciliation';
import { isClubJaqkProtectedDemoMutation } from '../../../src/lib/commander/clubJaqkDemo24x7';

const MAX_PAIRED_DEVICES_TRACKED = 200;
const PING_TTL_MS = 24 * 60 * 60 * 1000;
const FLEET_PAIRING_SHEET_MAX_TABLES = 50;
const FLEET_POWER_MAX_TABLES = 200;
const POWER_BROADCAST_BATCH_SIZE = 64; // broadcastTableSync caps a single table_numbers payload at 64.
const FLEET_PAIRING_SHEET_TTL_MS = PAIRING_CODE_TTL_MS;
const ONLINE_HEARTBEAT_TTL_MS = 2 * 60 * 1000;
const VALID_CAMERA_PERMISSIONS = new Set(['granted', 'denied', 'prompt', 'unavailable', 'unknown']);
const VALID_SYNC_MODES = new Set(['live', 'polling', 'offline']);
const VALID_POWER_MODES = new Set(['dim', 'wake']);
const REASSIGN_BROADCAST_TIMEOUT_MS = 2000;

/**
 * Fire-and-forget Realtime broadcast for tablet reassignment revocation that
 * explicitly includes `reassigned_to_table` (alongside `to_table`) so the old
 * tablet's instant revocation banner immediately displays the destination table.
 */
function broadcastReassignedDeviceRevoke({
  venueId,
  fromTable = null,
  toTable,
  deviceId = null,
  reason = 'device_revoked',
  reloadIdle = false,
} = {}) {
  try {
    if (venueId === undefined || venueId === null || venueId === '') return;
    const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/+$/, '');
    const serviceToken = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    if (!supabaseUrl || !serviceToken || typeof fetch !== 'function') return;

    const isPlaceholderHost = /^https?:\/\/[^/]*\.invalid(?:\/|$)/i.test(supabaseUrl);
    if (isPlaceholderHost && !fetch.mock && typeof fetch.mockClear !== 'function') return;

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => {
          try { controller.abort(); } catch { /* ignore */ }
        }, REASSIGN_BROADCAST_TIMEOUT_MS)
      : null;
    if (timer && typeof timer.unref === 'function') timer.unref();

    const parsedVenueId = /^\d+$/.test(String(venueId).trim()) ? Number(venueId) : venueId;
    const parsedFromTable = fromTable != null && fromTable !== '' ? Number(fromTable) : null;
    const parsedToTable = toTable != null && toTable !== '' ? Number(toTable) : null;
    const safeDeviceId = deviceId != null && String(deviceId).trim() ? String(deviceId).trim().slice(0, 64) : null;

    const payload = {
      venue_id: parsedVenueId,
      tournament_id: null,
      table_number: Number.isFinite(parsedFromTable) ? parsedFromTable : null,
      reason: String(reason || 'device_revoked'),
      event_type: String(reason || 'device_revoked'),
      ts: Date.now(),
      scope: safeDeviceId ? 'device' : 'table',
      ...(reloadIdle ? { reload_idle: true } : {}),
    };
    if (safeDeviceId) payload.device_id = safeDeviceId;
    if (Number.isFinite(parsedToTable)) {
      payload.to_table = parsedToTable;
      payload.reassigned_to_table = parsedToTable;
    }

    const body = JSON.stringify({
      messages: [
        {
          topic: `commander-table-sync-${venueId}`,
          event: 'table_sync',
          payload,
        },
      ],
    });

    Promise.resolve(
      fetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceToken,
          Authorization: `Bearer ${serviceToken}`,
        },
        body,
        ...(controller ? { signal: controller.signal } : {}),
      })
    )
      .catch(() => {})
      .finally(() => {
        if (timer) clearTimeout(timer);
      });
  } catch {
    // Non-fatal fire-and-forget realtime broadcast
  }
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealer/device-token');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseTableNumber(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^\d+$/.test(raw.trim()))) return NaN;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 9999 ? n : NaN;
}

/**
 * Strictly validate and bound incoming device heartbeat telemetry.
 * Always stamps `telemetry_at` on the server.
 */
export function validateDeviceTelemetry(raw, nowIso = new Date().toISOString()) {
  if (raw === undefined || raw === null) {
    return { ok: true, telemetry: null };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Telemetry Must Be A JSON Object' };
  }

  let batteryPct = null;
  if (raw.battery_pct !== undefined && raw.battery_pct !== null && raw.battery_pct !== '') {
    const parsed = Number(raw.battery_pct);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      return { ok: false, error: 'Battery Percentage Must Be Between 0 And 100' };
    }
    batteryPct = Math.round(parsed);
  }

  let batteryCharging = null;
  if (raw.battery_charging !== undefined && raw.battery_charging !== null) {
    if (typeof raw.battery_charging !== 'boolean') {
      return { ok: false, error: 'Battery Charging Must Be True Or False' };
    }
    batteryCharging = raw.battery_charging;
  }

  let wakeLock = null;
  if (raw.wake_lock !== undefined && raw.wake_lock !== null) {
    if (typeof raw.wake_lock !== 'boolean') {
      return { ok: false, error: 'Wake Lock Must Be True Or False' };
    }
    wakeLock = raw.wake_lock;
  }

  let cameraPermission = 'unknown';
  if (raw.camera_permission !== undefined && raw.camera_permission !== null && raw.camera_permission !== '') {
    const cam = String(raw.camera_permission).trim().toLowerCase();
    if (!VALID_CAMERA_PERMISSIONS.has(cam)) {
      return { ok: false, error: 'Camera Permission Must Be Granted, Denied, Prompt, Unavailable, Or Unknown' };
    }
    cameraPermission = cam;
  }

  let syncMode = 'live';
  if (raw.sync_mode !== undefined && raw.sync_mode !== null && raw.sync_mode !== '') {
    const mode = String(raw.sync_mode).trim().toLowerCase();
    if (!VALID_SYNC_MODES.has(mode)) {
      return { ok: false, error: 'Sync Mode Must Be Live, Polling, Or Offline' };
    }
    syncMode = mode;
  }

  let appVersion = null;
  if (raw.app_version !== undefined && raw.app_version !== null && raw.app_version !== '') {
    if (typeof raw.app_version !== 'string') {
      return { ok: false, error: 'App Version Must Be A String' };
    }
    const cleaned = raw.app_version.replace(/[\r\n\t\x00-\x1f]/g, '').trim();
    if (cleaned.length > 32) {
      return { ok: false, error: 'App Version Must Be At Most 32 Characters' };
    }
    appVersion = cleaned || null;
  }

  let cameraMetrics = null;
  if (raw.camera_metrics && typeof raw.camera_metrics === 'object' && !Array.isArray(raw.camera_metrics)) {
    const cm = raw.camera_metrics;
    const engine = cm.engine === 'native' || cm.engine === 'zxing-wasm' ? cm.engine : null;
    const clampInt = (v, max = 100000) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.min(max, Math.round(n)) : 0;
    };
    const avgMs = cm.avg_decode_ms !== null && cm.avg_decode_ms !== undefined && Number.isFinite(Number(cm.avg_decode_ms))
      ? Math.min(60000, Math.max(0, Math.round(Number(cm.avg_decode_ms))))
      : null;
    const lastMs = cm.last_decode_ms !== null && cm.last_decode_ms !== undefined && Number.isFinite(Number(cm.last_decode_ms))
      ? Math.min(60000, Math.max(0, Math.round(Number(cm.last_decode_ms))))
      : null;
    cameraMetrics = {
      engine,
      native_decodes: clampInt(cm.native_decodes),
      wasm_decodes: clampInt(cm.wasm_decodes),
      avg_decode_ms: avgMs,
      last_decode_ms: lastMs,
      error_count: clampInt(cm.error_count),
    };
  }

  return {
    ok: true,
    telemetry: {
      battery_pct: batteryPct,
      battery_charging: batteryCharging,
      wake_lock: wakeLock,
      camera_permission: cameraPermission,
      ...(cameraMetrics ? { camera_metrics: cameraMetrics } : {}),
      sync_mode: syncMode,
      app_version: appVersion,
      telemetry_at: nowIso,
    },
  };
}

export function extractTelemetryFromConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  const nested = config.telemetry && typeof config.telemetry === 'object' && !Array.isArray(config.telemetry)
    ? config.telemetry
    : null;
  const rawPct = nested?.battery_pct ?? config.battery_pct ?? config.battery_level ?? null;
  let batteryPct = null;
  if (rawPct !== null && rawPct !== undefined && rawPct !== '') {
    const n = Number(rawPct);
    if (Number.isFinite(n) && n >= 0 && n <= 100) batteryPct = Math.round(n);
  }
  const rawCharging = nested?.battery_charging ?? config.battery_charging ?? config.is_charging;
  const batteryCharging = typeof rawCharging === 'boolean' ? rawCharging : null;
  const rawWake = nested?.wake_lock ?? config.wake_lock;
  const wakeLock = typeof rawWake === 'boolean' ? rawWake : null;
  const rawCam = String(nested?.camera_permission ?? config.camera_permission ?? '').trim().toLowerCase();
  const cameraPermission = VALID_CAMERA_PERMISSIONS.has(rawCam) ? rawCam : 'unknown';
  const rawSync = String(nested?.sync_mode ?? config.sync_mode ?? '').trim().toLowerCase();
  const syncMode = VALID_SYNC_MODES.has(rawSync) ? rawSync : 'live';
  const rawVer = nested?.app_version ?? config.app_version ?? null;
  const appVersion = typeof rawVer === 'string' && rawVer.trim() ? rawVer.trim().slice(0, 32) : null;
  const telemetryAt = nested?.telemetry_at ?? config.telemetry_at ?? config.battery_reported_at ?? null;

  const hasAnySignal = Boolean(
    nested
    || batteryPct !== null
    || batteryCharging !== null
    || wakeLock !== null
    || rawCam
    || rawSync
    || appVersion
    || telemetryAt
  );
  if (!hasAnySignal) return null;

  const rawCamMetrics = nested?.camera_metrics && typeof nested.camera_metrics === 'object' && !Array.isArray(nested.camera_metrics)
    ? nested.camera_metrics
    : null;

  return {
    battery_pct: batteryPct,
    battery_charging: batteryCharging,
    wake_lock: wakeLock,
    camera_permission: cameraPermission,
    ...(rawCamMetrics ? { camera_metrics: rawCamMetrics } : {}),
    sync_mode: syncMode,
    app_version: appVersion,
    telemetry_at: telemetryAt,
  };
}

export function deriveTelemetryHealth(telemetry) {
  const low_battery = Boolean(
    telemetry
    && telemetry.battery_pct !== null
    && telemetry.battery_pct <= 15
    && telemetry.battery_charging === false
  );
  const sync_degraded = Boolean(
    telemetry
    && (telemetry.sync_mode === 'polling' || telemetry.sync_mode === 'offline')
  );
  return { low_battery, sync_degraded };
}

async function audit(action, staff, metadata, req) {
  try {
    const targetId = metadata.device_id
      ? String(metadata.device_id)
      : metadata.table_number
        ? `table-${metadata.table_number}`
        : 'venue';
    const targetName = metadata.table_number
      ? `Table ${metadata.table_number} Tablet`
      : metadata.device_id
        ? `Tablet ${String(metadata.device_id).slice(-8).toUpperCase()}`
        : 'Floor Devices';
    return await logAction(
      { action, category: 'settings' },
      {
        venueId: staff.venue_id,
        staffId: staff.id,
        targetType: 'commander_device',
        targetId,
        targetName,
        metadata,
        req,
      }
    );
  } catch (auditErr) {
    console.warn('[dealer/device-token] audit log warning:', auditErr?.message || auditErr);
  }
}

function entryMatchesTarget(entry, key, { tableNumber = null, pairingId = null, rawDeviceId = null, cutoff = null }) {
  if (tableNumber !== null) {
    // A manager may pair another tablet between the committed cutoff and cleanup.
    const issuedAt = parseHeartbeatDeviceId(entry?.device_id)?.issued_at ?? Date.parse(entry?.issued_at);
    if (cutoff !== null && issuedAt > cutoff) return false;
    if (key !== null && Number(key) === tableNumber) return true;
    if (entry && typeof entry === 'object') {
      if (Number(entry.table_number) === tableNumber) return true;
      const hb = parseHeartbeatDeviceId(entry.device_id);
      if (hb && hb.table_number === tableNumber) return true;
    }
  }
  if (pairingId) {
    if (key !== null && (String(key) === pairingId || String(key) === rawDeviceId || extractPairingId(String(key)) === pairingId)) {
      return true;
    }
    if (entry && typeof entry === 'object') {
      if (entry.pairing_id === pairingId || entry.device_id === pairingId || entry.device_id === rawDeviceId) {
        return true;
      }
      if (extractPairingId(entry.device_id) === pairingId) return true;
    }
  }
  return false;
}

function removeRevokedFromCollection(collection, target) {
  if (Array.isArray(collection)) {
    const next = collection.filter((item) => !entryMatchesTarget(item, null, target));
    return { changed: next.length !== collection.length, value: next };
  }
  if (collection && typeof collection === 'object') {
    let changed = false;
    const next = {};
    for (const [k, v] of Object.entries(collection)) {
      if (entryMatchesTarget(v, k, target)) {
        changed = true;
      } else {
        next[k] = v;
      }
    }
    return { changed, value: next };
  }
  return { changed: false, value: collection };
}

/**
 * Best-effort cleanup of active `tc_config.paired_devices` and `tc_config.table_devices`
 * entries after an authoritative revocation has already persisted.
 */
async function syncRevokedRegistries(supabase, venueId, target, updatedBy) {
  for (const key of ['paired_devices', 'table_devices']) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const current = await readDeviceRevocationState(supabase, venueId);
      if (current.error) break;
      const tc = current.row?.desk_customization?.tc_config;
      if (!tc || tc[key] === undefined || tc[key] === null) break;
      const cleaned = removeRevokedFromCollection(tc[key], target);
      if (!cleaned.changed) break;
      const saved = await patchDeskKeyIfUnchanged(supabase, {
        venueId,
        readRow: current.row,
        path: ['tc_config', key],
        value: cleaned.value,
        updatedBy,
      });
      if (saved.conflict) continue;
      if (saved.error) {
        console.warn(`[dealer/device-token] ${key} cleanup warning:`, saved.error?.message || saved.error);
      }
      break;
    }
  }
}

/**
 * Best-effort tracking of active paired tablet metadata in `tc_config.paired_devices`
 * so diagnostics and fleet controls see paired tablets even before their first poll.
 */
async function recordPairedDeviceBestEffort(supabase, venueId, record, updatedBy) {
  try {
    const hb = parseHeartbeatDeviceId(record.device_id);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await readDeviceRevocationState(supabase, venueId);
      if (current.error) throw current.error;
      // Rebuild against the winner's state only after a confirmed write conflict.
      if (hb && isDeviceCredentialRevoked({ ...hb, kind: 'tablet', venue_id: venueId }, current).revoked) return;
      const tc = current.row?.desk_customization?.tc_config;
      const existing = Array.isArray(tc?.paired_devices) ? tc.paired_devices : [];
      const next = [
        record,
        ...existing.filter((d) => d && d.pairing_id !== record.pairing_id),
      ].slice(0, MAX_PAIRED_DEVICES_TRACKED);
      const saved = await patchDeskKeyIfUnchanged(supabase, {
        venueId,
        readRow: current.row,
        path: ['tc_config', 'paired_devices'],
        value: next,
        updatedBy,
      });
      if (saved.conflict) continue;
      if (saved.error) throw saved.error;
      return;
    }
    console.warn('[dealer/device-token] paired_devices registration conflicted');
  } catch (err) {
    console.warn('[dealer/device-token] paired_devices record warning:', err?.message || err);
  }
}

/**
 * Look up a device's table_number from commander_table_displays and tc_config
 * BEFORE revoking/deleting it so instant device_revoked broadcasts include
 * BOTH device_id and table_number.
 */
async function resolveDeviceTableNumber(supabase, venueId, { pairingId = null, rawDeviceId = null }) {
  try {
    const rawStr = rawDeviceId ? String(rawDeviceId).trim() : '';
    const directHb = rawStr ? parseHeartbeatDeviceId(rawStr) : null;
    if (directHb && Number.isInteger(directHb.table_number)) {
      return directHb.table_number;
    }

    const { data: displayRows, error: dispErr } = await supabase
      .from('commander_table_displays')
      .select('device_id, config')
      .eq('venue_id', venueId)
      .eq('device_type', 'tablet')
      .limit(500);

    if (dispErr) {
      console.warn('[dealer/device-token] resolveDeviceTableNumber display lookup warning:', dispErr.message || dispErr);
    } else {
      for (const row of Array.isArray(displayRows) ? displayRows : []) {
        const devId = String(row?.device_id || '');
        if (!devId) continue;
        const matches = (rawStr && devId === rawStr)
          || (pairingId && (devId === pairingId || extractPairingId(devId) === pairingId));
        if (!matches) continue;
        const parsedHb = parseHeartbeatDeviceId(devId);
        if (parsedHb && Number.isInteger(parsedHb.table_number)) {
          return parsedHb.table_number;
        }
        const cfgTable = parseTableNumber(row?.config?.table_number);
        if (Number.isInteger(cfgTable)) {
          return cfgTable;
        }
      }
    }

    const current = await readDeviceRevocationState(supabase, venueId);
    if (!current.error) {
      const tc = current.row?.desk_customization?.tc_config;
      for (const key of ['paired_devices', 'table_devices']) {
        const collection = tc?.[key];
        if (Array.isArray(collection)) {
          for (const item of collection) {
            if (!entryMatchesTarget(item, null, { pairingId, rawDeviceId: rawStr || null })) continue;
            const tn = parseTableNumber(item?.table_number);
            if (Number.isInteger(tn)) return tn;
            const itemHb = parseHeartbeatDeviceId(item?.device_id);
            if (itemHb && Number.isInteger(itemHb.table_number)) return itemHb.table_number;
          }
        } else if (collection && typeof collection === 'object') {
          for (const [k, item] of Object.entries(collection)) {
            if (!entryMatchesTarget(item, k, { pairingId, rawDeviceId: rawStr || null })) continue;
            const tn = parseTableNumber(item?.table_number ?? k);
            if (Number.isInteger(tn)) return tn;
            const itemHb = parseHeartbeatDeviceId(item?.device_id);
            if (itemHb && Number.isInteger(itemHb.table_number)) return itemHb.table_number;
          }
        }
      }
    }
  } catch (err) {
    console.warn('[dealer/device-token] resolveDeviceTableNumber warning:', err?.message || err);
  }
  return null;
}

/**
 * Best-effort removal of revoked tablet heartbeat row(s) from commander_table_displays
 * so Fleet Status, Needs Attention, and Closeout Checklist update immediately.
 */
async function cleanupDisplayRows(supabase, venueId, { tableNumber = null, pairingId = null, cutoff = null, all = false }) {
  try {
    if (!all && !pairingId && tableNumber === null) return;
    // Fetch bounded venue tablet rows and match exact pairing_id or table_number in JS
    // so SQL LIKE metacharacters (`_`, `%`) in a pairingId can never wildcard-delete other tablets.
    const { data: rows, error: listErr } = await supabase
      .from('commander_table_displays')
      .select('id, device_id')
      .eq('venue_id', venueId)
      .eq('device_type', 'tablet')
      .limit(500);
    if (listErr) {
      console.warn('[dealer/device-token] display row lookup warning:', listErr.message || listErr);
      return;
    }
    const matchedIds = (Array.isArray(rows) ? rows : [])
      .filter((row) => {
        if (all) return Boolean(row?.id);
        const devId = String(row?.device_id || '');
        if (!devId) return false;
        if (pairingId) {
          const parsedPid = extractPairingId(devId);
          return parsedPid === pairingId || devId === pairingId;
        }
        const parsed = parseHeartbeatDeviceId(devId);
        return parsed !== null && Number(parsed.table_number) === Number(tableNumber)
          && (cutoff === null || parsed.issued_at <= cutoff);
      })
      .map((row) => row.id)
      .filter(Boolean);
    if (!matchedIds.length) return;
    const { error } = await supabase
      .from('commander_table_displays')
      .delete()
      .eq('venue_id', venueId)
      .in('id', matchedIds);
    if (error) {
      console.warn('[dealer/device-token] display row cleanup warning:', error.message || error);
    }
  } catch (err) {
    console.warn('[dealer/device-token] display row cleanup warning:', err?.message || err);
  }
}

async function handleGet(req, res) {
  const staff = await guardStaff(req, res);
  if (!staff) return;

  const requestedVenueId = req.query?.venue_id;
  if (requestedVenueId !== undefined && requestedVenueId !== null && String(requestedVenueId).trim() !== '') {
    if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Paired Devices')) return;
  }

  const venueId = staff.venue_id;
  const sb = getSupabase();
  const now = Date.now();

  const getAction = String(req.query?.action || '').trim().toLowerCase();
  if (getAction === 'audit_log') {
    if (denyUnlessRole(res, staff, ['owner', 'manager', 'admin'], 'Tablet Activity Log')) return;
    const { data: logs, error: logErr } = await sb
      .from('commander_audit_logs')
      .select('id, action, actor_name, metadata, created_at')
      .eq('venue_id', venueId)
      .in('action', [
        'tablet_claimed',
        'tablet_offline_takeover',
        'tablet_active_replaced',
        'tablet_fleet_resynced',
        'tablet_asset_tag_updated',
        'tablet_dim_schedule_updated',
        'tablet_fleet_sleep',
        'tablet_fleet_wake',
        'tablet_qr_rotated',
        'tablet_health_digest',
        'device_credentials_revoked',
        'device_credential_revoked',
        'device_paired_via_qr',
      ])
      .order('created_at', { ascending: false })
      .limit(20);
    if (logErr) {
      console.warn('[dealer/device-token] GET audit_log error:', logErr.message || logErr);
      return res.status(200).json({ success: true, data: { events: [] } });
    }
    return res.status(200).json({ success: true, data: { events: Array.isArray(logs) ? logs : [] } });
  }

  if (getAction === 'reconcile_downs') {
    if (denyUnlessRole(res, staff, ['owner', 'manager', 'admin'], 'Dealer Down Reconciliation')) return;
    const sinceIso = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const [shiftsRes, rotsRes, staffRes] = await Promise.all([
      sb
        .from('commander_time_clock')
        .select('id, staff_id, clock_in, clock_out')
        .eq('venue_id', venueId)
        .gte('clock_in', sinceIso)
        .limit(200),
      sb
        .from('commander_dealer_rotations')
        .select('id, dealer_id, dealer_name, table_number, started_at, ended_at')
        .eq('venue_id', venueId)
        .gte('started_at', sinceIso)
        .limit(500),
      sb
        .from('commander_staff')
        .select('id, display_name, role')
        .eq('venue_id', venueId)
        .eq('is_active', true)
        .limit(300),
    ]);
    const staffMap = new Map(
      (Array.isArray(staffRes.data) ? staffRes.data : []).map((s) => [String(s.id), s])
    );
    const dealerShifts = (Array.isArray(shiftsRes.data) ? shiftsRes.data : [])
      .map((sh) => {
        const st = staffMap.get(String(sh.staff_id));
        const role = String(st?.role || '').toLowerCase();
        if (st && !['dealer', 'dualrate'].includes(role)) return null;
        return { ...sh, staff_name: st?.display_name || 'Dealer' };
      })
      .filter(Boolean);
    const result = reconcileDealerDownsAndShifts({
      shifts: dealerShifts,
      rotations: Array.isArray(rotsRes.data) ? rotsRes.data : [],
      nowMs: now,
    });
    return res.status(200).json({ success: true, data: result });
  }

  const [revocationState, displaysRes] = await Promise.all([
    readDeviceRevocationState(sb, venueId, now),
    sb
      .from('commander_table_displays')
      .select('device_id, device_name, device_type, is_online, last_heartbeat, config')
      .eq('venue_id', venueId)
      .eq('device_type', 'tablet')
      .order('last_heartbeat', { ascending: false, nullsFirst: false })
      .limit(500),
  ]);

  if (revocationState.error) {
    console.warn('[dealer/device-token] GET revocation state error:', revocationState.error?.message || revocationState.error);
    return res.status(503).json({
      success: false,
      error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Load Device Registry - Try Again' },
    });
  }
  if (displaysRes.error) {
    console.warn('[dealer/device-token] GET displays error:', displaysRes.error?.message || displaysRes.error);
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Could Not Load Paired Devices' },
    });
  }

  const tcConfig = revocationState.row?.desk_customization?.tc_config && typeof revocationState.row.desk_customization.tc_config === 'object'
    ? revocationState.row.desk_customization.tc_config
    : {};
  const pairedRecords = Array.isArray(tcConfig.paired_devices) ? tcConfig.paired_devices : [];
  const pairedById = new Map();
  for (const rec of pairedRecords) {
    const pid = rec?.pairing_id || extractPairingId(rec?.device_id);
    if (pid) pairedById.set(pid, rec);
  }

  const byPairingId = new Map();

  for (const row of Array.isArray(displaysRes.data) ? displaysRes.data : []) {
    if (row?.config && typeof row.config === 'object' && row.config.pairing_pending === true) continue;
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

    const metaRec = pairedById.get(hb.pairing_id) || null;
    const telemetry = extractTelemetryFromConfig(row.config);
    const { low_battery, sync_degraded } = deriveTelemetryHealth(telemetry);
    const lastMs = row.last_heartbeat ? Date.parse(row.last_heartbeat) : NaN;
    const isOnline = Boolean(row.is_online && Number.isFinite(lastMs) && now - lastMs < ONLINE_HEARTBEAT_TTL_MS);

    byPairingId.set(hb.pairing_id, {
      device_id: row.device_id,
      pairing_id: hb.pairing_id,
      pairing_label: hb.pairing_id.slice(-8).toUpperCase(),
      table_number: hb.table_number,
      device_name: row.device_name || `Table ${hb.table_number} Tablet`,
      kind: 'tablet',
      is_online: isOnline,
      last_heartbeat: row.last_heartbeat || null,
      issued_at: metaRec?.issued_at || new Date(hb.issued_at).toISOString(),
      expires_at: metaRec?.expires_at || new Date(hb.issued_at + DEVICE_CREDENTIAL_TTL_MS).toISOString(),
      telemetry,
      low_battery,
      sync_degraded,
    });
  }

  for (const rec of pairedRecords) {
    if (!rec || typeof rec !== 'object' || rec.status === 'revoked') continue;
    const pid = rec.pairing_id || extractPairingId(rec.device_id);
    if (!pid || byPairingId.has(pid)) continue;
    const hb = parseHeartbeatDeviceId(rec.device_id);
    const tableNum = Number(rec.table_number ?? hb?.table_number);
    if (!Number.isInteger(tableNum) || tableNum < 1) continue;
    const issuedMs = hb?.issued_at || (rec.issued_at ? Date.parse(rec.issued_at) : now);
    if (!Number.isFinite(issuedMs) || now - issuedMs > DEVICE_CREDENTIAL_TTL_MS) continue;
    const credLike = {
      kind: rec.kind || 'tablet',
      venue_id: String(venueId),
      table_number: tableNum,
      version: hb?.version ?? revocationState.version,
      issued_at: issuedMs,
      pairing_id: pid,
    };
    if (isDeviceCredentialRevoked(credLike, revocationState, now).revoked) continue;

    const telemetry = extractTelemetryFromConfig(rec.telemetry ? { telemetry: rec.telemetry } : rec);
    const { low_battery, sync_degraded } = deriveTelemetryHealth(telemetry);
    byPairingId.set(pid, {
      device_id: rec.device_id || pid,
      pairing_id: pid,
      pairing_label: pid.slice(-8).toUpperCase(),
      table_number: tableNum,
      device_name: rec.device_name || `Table ${tableNum} Tablet`,
      kind: rec.kind || 'tablet',
      is_online: false,
      last_heartbeat: rec.last_heartbeat || null,
      issued_at: rec.issued_at || new Date(issuedMs).toISOString(),
      expires_at: rec.expires_at || new Date(issuedMs + DEVICE_CREDENTIAL_TTL_MS).toISOString(),
      telemetry,
      low_battery,
      sync_degraded,
    });
  }

  const devices = [...byPairingId.values()].sort(
    (a, b) => a.table_number - b.table_number || a.pairing_label.localeCompare(b.pairing_label)
  );

  return res.status(200).json({
    success: true,
    data: {
      venue_id: venueId,
      devices,
      fleet_power_mode: tcConfig.fleet_power_mode || null,
      asset_tags: tcConfig.tablet_asset_tags && typeof tcConfig.tablet_asset_tags === 'object' ? tcConfig.tablet_asset_tags : {},
      dim_schedule: tcConfig.tablet_dim_schedule && typeof tcConfig.tablet_dim_schedule === 'object' ? tcConfig.tablet_dim_schedule : null,
    },
  });
}

async function handleHeartbeat(req, res) {
  const sb = getSupabase();
  const caller = await resolveTableTabletCaller(req, res, sb, { allowDevice: true, allowKiosk: true });
  if (!caller.ok) return;

  if (caller.access !== 'device' || !caller.device) {
    return res.status(403).json({
      success: false,
      error: { code: 'DEVICE_REQUIRED', message: 'Paired Device Credential Is Required For Heartbeat' },
    });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (body.table_number !== undefined && body.table_number !== null && body.table_number !== '') {
    const requestedTable = parseTableNumber(body.table_number);
    if (!Number.isInteger(requestedTable)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required' },
      });
    }
    if (caller.device.kind === 'tablet' && denyWrongDeviceTable(res, caller, requestedTable)) return;
  }

  const nowIso = new Date().toISOString();
  const validated = validateDeviceTelemetry(body.telemetry, nowIso);
  if (!validated.ok) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: validated.error },
    });
  }

  const dev = caller.device;
  const venueId = caller.venueId;
  const isTablet = dev.kind === 'tablet';
  const tableNum = isTablet ? dev.table_number : null;
  const heartbeatDeviceId = isTablet
    ? `paired-${venueId}-table-${tableNum}-v${dev.version}-${dev.pairing_id}-${dev.issued_at}`
    : `paired-${venueId}-kiosk-v${dev.version}-${dev.pairing_id}-${dev.issued_at}`;

  const { data: existingDisplay, error: readErr } = await sb
    .from('commander_table_displays')
    .select('config')
    .eq('device_id', heartbeatDeviceId)
    .eq('venue_id', venueId)
    .maybeSingle();

  if (readErr) {
    console.warn('[dealer/device-token] heartbeat display read error:', readErr.message || readErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Could Not Load Device Display Record' },
    });
  }

  const baseConfig = existingDisplay?.config && typeof existingDisplay.config === 'object' && !Array.isArray(existingDisplay.config)
    ? existingDisplay.config
    : {};
  const telemetry = validated.telemetry;
  const resolvedCameraPermission = telemetry?.camera_permission && telemetry.camera_permission !== 'unknown'
    ? telemetry.camera_permission
    : (baseConfig.camera_permission || baseConfig.telemetry?.camera_permission || telemetry?.camera_permission || 'unknown');
  const mergedConfig = telemetry
    ? {
        ...baseConfig,
        telemetry: {
          ...(baseConfig.telemetry && typeof baseConfig.telemetry === 'object' && !Array.isArray(baseConfig.telemetry) ? baseConfig.telemetry : {}),
          ...telemetry,
          camera_permission: resolvedCameraPermission,
        },
        ...(telemetry.battery_pct !== null ? { battery_pct: telemetry.battery_pct, battery_level: telemetry.battery_pct } : {}),
        ...(telemetry.battery_charging !== null ? { battery_charging: telemetry.battery_charging, is_charging: telemetry.battery_charging } : {}),
        battery_reported_at: nowIso,
        wake_lock: telemetry.wake_lock,
        camera_permission: resolvedCameraPermission,
        sync_mode: telemetry.sync_mode,
        app_version: telemetry.app_version,
        telemetry_at: nowIso,
      }
    : baseConfig;

  const { error: upsertErr } = await sb
    .from('commander_table_displays')
    .upsert({
      device_id: heartbeatDeviceId,
      venue_id: venueId,
      device_name: isTablet ? `Table ${tableNum} Tablet` : 'Floor Kiosk',
      device_type: isTablet ? 'tablet' : 'kiosk',
      is_online: true,
      last_heartbeat: nowIso,
      config: mergedConfig,
    }, {
      onConflict: 'device_id',
      ignoreDuplicates: false,
    });

  if (upsertErr) {
    console.warn('[dealer/device-token] heartbeat upsert error:', upsertErr.message || upsertErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Could Not Save Device Heartbeat' },
    });
  }

  const effectiveTelemetry = telemetry || extractTelemetryFromConfig(mergedConfig);
  const { low_battery, sync_degraded } = deriveTelemetryHealth(effectiveTelemetry);

  return res.status(200).json({
    success: true,
    data: {
      action: 'heartbeat',
      device_id: heartbeatDeviceId,
      pairing_id: dev.pairing_id,
      table_number: tableNum,
      last_heartbeat: nowIso,
      telemetry: effectiveTelemetry,
      low_battery,
      sync_degraded,
    },
  });
}

async function handleFleetPairingSheet(req, res) {
  const sb = getSupabase();
  const caller = await resolveTableTabletCaller(req, res, sb, { allowDevice: false });
  if (!caller.ok) return;
  const staff = caller.staff;
  if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Fleet Pairing QR Sheet')) return;

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (body.venue_id !== undefined && body.venue_id !== null && String(body.venue_id).trim() !== '') {
    if (denyCrossVenue(res, staff, { venue_id: body.venue_id }, 'Fleet Pairing QR Sheet')) return;
  }

  let requestedNumbers = null;
  if (body.table_numbers !== undefined && body.table_numbers !== null) {
    if (!Array.isArray(body.table_numbers)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Table Numbers Must Be A List' },
      });
    }
    const parsedList = [];
    const seen = new Set();
    for (const rawNum of body.table_numbers) {
      const n = parseTableNumber(rawNum);
      if (!Number.isInteger(n)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'All Table Numbers Must Be Valid Integers' },
        });
      }
      if (!seen.has(n)) {
        seen.add(n);
        parsedList.push(n);
      }
    }
    if (parsedList.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'At Least One Table Number Is Required' },
      });
    }
    if (parsedList.length > FLEET_PAIRING_SHEET_MAX_TABLES) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: `At Most ${FLEET_PAIRING_SHEET_MAX_TABLES} Tables Allowed Per Pairing Sheet` },
      });
    }
    requestedNumbers = parsedList.sort((a, b) => a - b);
  }

  let tablesQuery = sb
    .from('commander_tables')
    .select('id, table_number, table_name')
    .eq('venue_id', staff.venue_id)
    .order('table_number', { ascending: true })
    .limit(FLEET_PAIRING_SHEET_MAX_TABLES);
  if (requestedNumbers) {
    tablesQuery = tablesQuery.in('table_number', requestedNumbers);
  }

  const [{ data: venueTables, error: tablesErr }, current] = await Promise.all([
    tablesQuery,
    readDeviceRevocationState(sb, staff.venue_id),
  ]);

  if (tablesErr) {
    console.warn('[dealer/device-token] fleet pairing sheet tables error:', tablesErr.message || tablesErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Could Not Verify Venue Tables' },
    });
  }
  if (current.error) {
    console.warn('[dealer/device-token] fleet pairing sheet state error:', current.error?.message || current.error);
    return res.status(503).json({
      success: false,
      error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Issue Pairing Sheet - Try Again' },
    });
  }

  const foundRows = Array.isArray(venueTables) ? venueTables : [];
  const tableByNumber = new Map(foundRows.map((t) => [Number(t.table_number), t]));

  if (requestedNumbers) {
    const missing = requestedNumbers.filter((n) => !tableByNumber.has(n));
    if (missing.length > 0) {
      return res.status(404).json({
        success: false,
        error: {
          code: 'NOT_FOUND',
          message: 'One Or More Requested Tables Were Not Found In This Venue',
          missing_tables: missing,
        },
      });
    }
  } else if (foundRows.length === 0) {
    return res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'No Tables Found For This Venue' },
    });
  }

  const targetNumbers = requestedNumbers || foundRows.map((t) => Number(t.table_number)).filter((n) => Number.isInteger(n) && n > 0);
  const nowMs = Date.now();
  const sheetExpiresAtIso = new Date(nowMs + FLEET_PAIRING_SHEET_TTL_MS).toISOString();
  const items = [];
  const pendingDisplayRows = [];

  for (const tableNum of targetNumbers) {
    const tableRow = tableByNumber.get(tableNum);
    const tableCutoff = Number(current.revoked_table_versions[String(tableNum)]) || 0;
    const issuedAt = Math.max(nowMs, tableCutoff + 1);
    const nonce = crypto.randomBytes(8).toString('hex');
    const deviceId = `paired-${staff.venue_id}-table-${tableNum}-v${current.version}-${nonce}-${issuedAt}`;
    let pairingCode;
    try {
      pairingCode = signPairingCode({
        deviceId,
        venueId: staff.venue_id,
        tableNumber: tableNum,
        version: current.version,
        ttlSeconds: PAIRING_CODE_TTL_SECONDS,
        nonce,
        now: issuedAt,
      });
    } catch (signErr) {
      console.warn('[dealer/device-token] fleet sheet signing failed:', signErr?.message || signErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Issue Fleet Pairing Sheet' },
      });
    }
    const pairingLabel = `T${String(tableNum).padStart(2, '0')}-${nonce.slice(0, 4).toUpperCase()}`;
    const pairingUrl = `/commander/tablet/${tableNum}?venue=${encodeURIComponent(String(staff.venue_id))}&pair=${encodeURIComponent(pairingCode)}`;

    items.push({
      table_number: tableNum,
      table_name: tableRow?.table_name || `Table ${tableNum}`,
      device_id: deviceId,
      pairing_code: pairingCode,
      pairing_label: pairingLabel,
      pairing_url: pairingUrl,
      qr_url: pairingUrl,
      expires_at: sheetExpiresAtIso,
      expires_in_seconds: PAIRING_CODE_TTL_SECONDS,
    });

    pendingDisplayRows.push({
      device_id: deviceId,
      venue_id: staff.venue_id,
      device_name: tableRow?.table_name ? `${tableRow.table_name} Tablet` : `Table ${tableNum} Tablet`,
      device_type: 'tablet',
      is_online: false,
      last_heartbeat: null,
      config: {
        pairing_pending: true,
        pairing_nonce: nonce,
        pairing_expires_at: sheetExpiresAtIso,
        table_number: tableNum,
      },
    });
  }

  if (pendingDisplayRows.length > 0) {
    const { error: seedErr } = await sb
      .from('commander_table_displays')
      .upsert(pendingDisplayRows, { onConflict: 'device_id', ignoreDuplicates: false });
    if (seedErr) {
      console.warn('[dealer/device-token] fleet pairing sheet display seed error:', seedErr.message || seedErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Could Not Register Fleet Pairing Sheet' },
      });
    }
  }

  await audit('fleet_pairing_sheet_issued', staff, {
    table_numbers: targetNumbers,
    count: items.length,
    expires_at: sheetExpiresAtIso,
    expires_in_seconds: PAIRING_CODE_TTL_SECONDS,
  }, req);

  return res.status(200).json({
    success: true,
    data: {
      venue_id: staff.venue_id,
      expires_at: sheetExpiresAtIso,
      expires_in_seconds: PAIRING_CODE_TTL_SECONDS,
      tables: items,
      items,
    },
  });
}

async function handleRedeemPairingCode(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const rawCode = typeof body.pairing_code === 'string' ? body.pairing_code.trim() : '';
  if (!rawCode) {
    return res.status(401).json({
      success: false,
      error: { code: 'INVALID_PAIRING_CODE', message: 'Valid Pairing Code Is Required' },
    });
  }

  const verified = verifyPairingCode(rawCode);
  if (!verified.ok) {
    return res.status(401).json({
      success: false,
      error: {
        code: verified.code,
        message: verified.code === 'PAIRING_CODE_EXPIRED'
          ? 'Pairing Code Has Expired - Request A Fresh Pairing Sheet From Floor Staff'
          : 'Invalid Pairing Code',
      },
    });
  }

  const {
    venue_id: rawVenueId,
    table_number: codeTableNumber,
    version: codeVersion,
    device_id: tokenDeviceId,
    iat: codeIat,
    nonce: codeNonce,
  } = verified.payload;

  // Fail closed: every redeemable pairing code MUST be bound to a pre-seeded
  // commander_table_displays row (zero unlimited 15-minute replay possible).
  if (typeof tokenDeviceId !== 'string' || !tokenDeviceId.trim()) {
    return res.status(401).json({
      success: false,
      error: { code: 'INVALID_PAIRING_CODE', message: 'Invalid Pairing Code' },
    });
  }

  const venueId = /^\d+$/.test(String(rawVenueId)) ? Number(rawVenueId) : rawVenueId;

  if (body.venue_id !== undefined && body.venue_id !== null && String(body.venue_id).trim() !== '') {
    if (String(body.venue_id).trim() !== String(venueId)) {
      return res.status(401).json({
        success: false,
        error: { code: 'VENUE_MISMATCH', message: 'Pairing Code Does Not Match This Venue' },
      });
    }
  }

  if (body.table_number !== undefined && body.table_number !== null && body.table_number !== '') {
    const requestedTable = parseTableNumber(body.table_number);
    if (!Number.isInteger(requestedTable) || Number(requestedTable) !== Number(codeTableNumber)) {
      return res.status(401).json({
        success: false,
        error: { code: 'TABLE_MISMATCH', message: 'Pairing Code Does Not Match This Table' },
      });
    }
  }

  const sb = getSupabase();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const current = await readDeviceRevocationState(sb, venueId, nowMs);
  if (current.error) {
    console.warn('[dealer/device-token] redeem revocation read error:', current.error?.message || current.error);
    return res.status(503).json({
      success: false,
      error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Verify Pairing Code - Try Again' },
    });
  }

  if (Number(codeVersion) !== Number(current.version)) {
    return res.status(401).json({
      success: false,
      error: { code: 'PAIRING_CODE_REVOKED', message: 'Pairing Code Was Revoked - Request A Fresh Pairing Sheet' },
    });
  }

  const tableCutoff = Number(current.revoked_table_versions[String(codeTableNumber)]) || 0;
  if (tableCutoff > 0 && Number(codeIat) <= tableCutoff) {
    return res.status(401).json({
      success: false,
      error: { code: 'PAIRING_CODE_REVOKED', message: 'Table Pairing Codes Were Revoked - Request A Fresh Pairing Sheet' },
    });
  }

  const tokenPairingId = extractPairingId(tokenDeviceId) || codeNonce;
  if (
    current.revoked_device_ids
    && (current.revoked_device_ids[tokenPairingId] || current.revoked_device_ids[tokenDeviceId])
  ) {
    return res.status(401).json({
      success: false,
      error: { code: 'PAIRING_CODE_REVOKED', message: 'Pairing Code Was Revoked - Request A Fresh Pairing Sheet' },
    });
  }

  let effectiveIssuedAt = Math.max(nowMs, tableCutoff + 1);
  let effectivePairingId = codeNonce;
  const resolvedDeviceId = tokenDeviceId.trim();

  const { data: displayRow, error: dispErr } = await sb
    .from('commander_table_displays')
    .select('device_id, venue_id, device_name, device_type, config')
    .eq('device_id', resolvedDeviceId)
    .eq('venue_id', venueId)
    .maybeSingle();

  if (dispErr) {
    console.warn('[dealer/device-token] redeem display read error:', dispErr.message || dispErr);
    return res.status(503).json({
      success: false,
      error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Verify Pairing Display - Try Again' },
    });
  }

  if (!displayRow) {
    return res.status(401).json({
      success: false,
      error: { code: 'PAIRING_CODE_REVOKED', message: 'Pairing Code Is No Longer Active' },
    });
  }

  const baseCfg = displayRow.config && typeof displayRow.config === 'object' && !Array.isArray(displayRow.config)
    ? displayRow.config
    : {};

  if (baseCfg.pairing_revoked === true || baseCfg.revoked === true) {
    return res.status(401).json({
      success: false,
      error: { code: 'PAIRING_CODE_REVOKED', message: 'Pairing Code Was Revoked' },
    });
  }

  const priorRedeemed = Array.isArray(baseCfg.redeemed_pairing_nonces) ? baseCfg.redeemed_pairing_nonces : [];
  if (baseCfg.redeemed_pairing_nonce === codeNonce || priorRedeemed.includes(codeNonce)) {
    return res.status(401).json({
      success: false,
      error: { code: 'PAIRING_CODE_ALREADY_USED', message: 'Pairing Code Has Already Been Redeemed' },
    });
  }

  if (baseCfg.pairing_pending !== true) {
    return res.status(401).json({
      success: false,
      error: { code: 'INVALID_PAIRING_CODE', message: 'Pairing Code Is Not Pending Redemption' },
    });
  }

  if (baseCfg.pairing_nonce !== codeNonce) {
    return res.status(401).json({
      success: false,
      error: { code: 'PAIRING_CODE_REVOKED', message: 'Pairing Code Does Not Match Pending Device' },
    });
  }

  if (body.exclusive === true) {
    const callerPairingId = resolveVerifiedCallerTablePairingId(req, venueId, codeTableNumber, current, nowMs);
    const activeCheck = await findActivePairedTableDevices(sb, venueId, codeTableNumber, current, nowMs, {
      excludePairingId: callerPairingId,
      excludeDeviceId: resolvedDeviceId,
    });
    if (activeCheck.error) {
      return res.status(503).json({
        success: false,
        error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Verify Table Availability - Try Again' },
      });
    }
    if (activeCheck.devices.length > 0) {
      const holder = activeCheck.devices[0];
      return res.status(409).json({
        success: false,
        error: {
          code: 'TABLE_ALREADY_TAKEN',
          message: `Table ${codeTableNumber} Is Already Assigned To Another Tablet`,
          table_number: codeTableNumber,
          pairing_label: holder.pairing_label || null,
        },
      });
    }
  }

  const nextCfg = {
    ...baseCfg,
    pairing_pending: false,
    redeemed_pairing_nonce: codeNonce,
    redeemed_pairing_nonces: [codeNonce, ...priorRedeemed.filter((n) => n !== codeNonce)].slice(0, 20),
    paired_at: nowIso,
    table_number: codeTableNumber,
  };
  delete nextCfg.pairing_nonce;

  const { data: burnedRow, error: burnErr } = await sb
    .from('commander_table_displays')
    .update({
      is_online: true,
      last_heartbeat: nowIso,
      config: nextCfg,
    })
    .eq('device_id', resolvedDeviceId)
    .eq('venue_id', venueId)
    .eq('config->>pairing_pending', 'true')
    .eq('config->>pairing_nonce', codeNonce)
    .select('device_id')
    .maybeSingle();

  if (burnErr) {
    console.warn('[dealer/device-token] redeem display burn error:', burnErr.message || burnErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Could Not Complete Device Pairing' },
    });
  }

  if (!burnedRow) {
    return res.status(401).json({
      success: false,
      error: { code: 'PAIRING_CODE_ALREADY_USED', message: 'Pairing Code Has Already Been Redeemed' },
    });
  }

  const hb = parseHeartbeatDeviceId(resolvedDeviceId);
  if (hb && Number(hb.table_number) === Number(codeTableNumber) && Number(hb.version) === Number(current.version)) {
    effectivePairingId = hb.pairing_id;
    if (hb.issued_at > tableCutoff && nowMs - hb.issued_at <= PAIRING_CODE_TTL_MS + 60_000) {
      effectiveIssuedAt = hb.issued_at;
    }
  } else {
    effectivePairingId = extractPairingId(resolvedDeviceId) || codeNonce;
  }

  let token;
  try {
    token = signDeviceCredential({
      kind: 'tablet',
      venue_id: venueId,
      table_number: codeTableNumber,
      version: current.version,
      issued_at: effectiveIssuedAt,
      pairing_id: effectivePairingId,
    });
  } catch (signErr) {
    console.warn('[dealer/device-token] redeem signing failed:', signErr?.message || signErr);
    return res.status(500).json({
      success: false,
      error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Pair This Device' },
    });
  }

  const parsed = parseDeviceCredential(token, effectiveIssuedAt);
  const pairingId = parsed.credential?.pairing_id || effectivePairingId;
  const expiresAtIso = new Date(effectiveIssuedAt + DEVICE_CREDENTIAL_TTL_MS).toISOString();
  const finalDeviceId = resolvedDeviceId || `paired-${venueId}-table-${codeTableNumber}-v${current.version}-${pairingId}-${effectiveIssuedAt}`;

  await recordPairedDeviceBestEffort(sb, venueId, {
    pairing_id: pairingId,
    device_id: finalDeviceId,
    table_number: codeTableNumber,
    kind: 'tablet',
    issued_at: new Date(effectiveIssuedAt).toISOString(),
    expires_at: expiresAtIso,
    status: 'active',
  }, null);

  await audit('pairing_code_redeemed', { venue_id: venueId, id: null }, {
    kind: 'tablet',
    table_number: codeTableNumber,
    device_id: finalDeviceId,
    pairing_id: pairingId,
    pairing_nonce: codeNonce,
  }, req);

  broadcastTableSync({
    venueId,
    tableNumber: codeTableNumber,
    reason: 'tablet_paired',
    event_type: 'tablet_paired',
    device_id: finalDeviceId,
  });

  return res.status(200).json({
    success: true,
    data: {
      device_token: token,
      token,
      credential: token,
      device_id: finalDeviceId,
      pairing_id: pairingId,
      pairing_label: pairingId ? String(pairingId).slice(-8).toUpperCase() : null,
      venue_id: venueId,
      table_number: codeTableNumber,
      kind: 'tablet',
      expires_at: expiresAtIso,
    },
  });
}

function resolveVerifiedCallerTablePairingId(req, venueId, tableNumber, revocationState, nowMs = Date.now()) {
  const rawHeader = req?.headers?.[DEVICE_CREDENTIAL_HEADER];
  const token = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (typeof token !== 'string' || !token.trim()) return null;
  const parsed = parseDeviceCredential(token.trim(), nowMs);
  if (parsed.error || !parsed.credential) return null;
  const cred = parsed.credential;
  if (cred.kind !== 'tablet') return null;
  if (String(cred.venue_id) !== String(venueId)) return null;
  if (Number(cred.table_number) !== Number(tableNumber)) return null;
  if (isDeviceCredentialRevoked(cred, revocationState, nowMs).revoked) return null;
  return cred.pairing_id || null;
}

/**
 * If the physical tablet switching tables presents a cryptographically valid,
 * non-revoked credential for a DIFFERENT table in the same venue, return its
 * pairing_id and table_number so the server can release the old table position
 * cleanly upon claiming/redeeming the new table.
 */
function resolveVerifiedPreviousTableDevice(req, body, venueId, nextTableNumber, revocationState, nowMs = Date.now()) {
  const rawHeader = req?.headers?.['x-previous-device-credential'] ?? body?.previous_device_credential;
  const token = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (typeof token !== 'string' || !token.trim()) return null;
  const parsed = parseDeviceCredential(token.trim(), nowMs);
  if (parsed.error || !parsed.credential) return null;
  const cred = parsed.credential;
  if (cred.kind !== 'tablet') return null;
  if (String(cred.venue_id) !== String(venueId)) return null;
  if (Number(cred.table_number) === Number(nextTableNumber)) return null;
  if (isDeviceCredentialRevoked(cred, revocationState, nowMs).revoked) return null;
  return cred.pairing_id ? { pairing_id: cred.pairing_id, table_number: Number(cred.table_number) } : null;
}

async function findActivePairedTableDevices(
  sb,
  venueId,
  tableNumber,
  revocationState,
  nowMs = Date.now(),
  { excludePairingId = null, excludeDeviceId = null } = {}
) {
  const { data: displayRows, error: dispErr } = await sb
    .from('commander_table_displays')
    .select('device_id, device_name, is_online, last_heartbeat, config')
    .eq('venue_id', venueId)
    .eq('device_type', 'tablet')
    .limit(500);

  if (dispErr) {
    console.warn('[dealer/device-token] active table check display error:', dispErr.message || dispErr);
    return { error: dispErr, devices: [] };
  }

  const byPairingId = new Map();

  for (const row of Array.isArray(displayRows) ? displayRows : []) {
    const devId = String(row?.device_id || '');
    if (!devId || (excludeDeviceId && devId === excludeDeviceId)) continue;
    const cfg = row?.config && typeof row.config === 'object' && !Array.isArray(row.config) ? row.config : {};
    if (cfg.pairing_pending === true || cfg.pairing_revoked === true || cfg.revoked === true) continue;
    const hb = parseHeartbeatDeviceId(devId);
    if (!hb || Number(hb.table_number) !== Number(tableNumber)) continue;
    if (hb.issued_at <= 0 || nowMs - hb.issued_at > DEVICE_CREDENTIAL_TTL_MS) continue;
    if (excludePairingId && hb.pairing_id === excludePairingId) continue;
    const credLike = {
      kind: 'tablet',
      venue_id: String(venueId),
      table_number: hb.table_number,
      version: hb.version,
      issued_at: hb.issued_at,
      pairing_id: hb.pairing_id,
    };
    if (isDeviceCredentialRevoked(credLike, revocationState, nowMs).revoked) continue;
    byPairingId.set(hb.pairing_id, {
      device_id: devId,
      pairing_id: hb.pairing_id,
      pairing_label: hb.pairing_id.slice(-8).toUpperCase(),
      table_number: hb.table_number,
    });
  }

  const tcConfig = revocationState?.row?.desk_customization?.tc_config && typeof revocationState.row.desk_customization.tc_config === 'object'
    ? revocationState.row.desk_customization.tc_config
    : {};
  const pairedRecords = Array.isArray(tcConfig.paired_devices) ? tcConfig.paired_devices : [];
  for (const rec of pairedRecords) {
    if (!rec || typeof rec !== 'object' || rec.status === 'revoked') continue;
    const pid = rec.pairing_id || extractPairingId(rec.device_id);
    if (!pid || byPairingId.has(pid)) continue;
    if (excludePairingId && pid === excludePairingId) continue;
    if (excludeDeviceId && rec.device_id === excludeDeviceId) continue;
    const hb = parseHeartbeatDeviceId(rec.device_id);
    const recTable = Number(rec.table_number ?? hb?.table_number);
    if (recTable !== Number(tableNumber)) continue;
    const issuedMs = hb?.issued_at || (rec.issued_at ? Date.parse(rec.issued_at) : nowMs);
    if (!Number.isFinite(issuedMs) || nowMs - issuedMs > DEVICE_CREDENTIAL_TTL_MS) continue;
    const credLike = {
      kind: rec.kind || 'tablet',
      venue_id: String(venueId),
      table_number: recTable,
      version: hb?.version ?? revocationState.version,
      issued_at: issuedMs,
      pairing_id: pid,
    };
    if (isDeviceCredentialRevoked(credLike, revocationState, nowMs).revoked) continue;
    byPairingId.set(pid, {
      device_id: rec.device_id || pid,
      pairing_id: pid,
      pairing_label: pid.slice(-8).toUpperCase(),
      table_number: recTable,
    });
  }

  return { error: null, devices: [...byPairingId.values()] };
}

async function handleClaimTable(req, res) {
  const staff = await guardStaff(req, res);
  if (!staff) return;

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (body.venue_id !== undefined && body.venue_id !== null && String(body.venue_id).trim() !== '') {
    if (denyCrossVenue(res, staff, { venue_id: body.venue_id }, 'Claim Table Tablet')) return;
  }

  const tableNumber = parseTableNumber(body.table_number);
  if (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > 9999) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required To Claim A Table' },
    });
  }

  const sb = getSupabase();
  const nowMs = Date.now();
  const [{ data: tableRow, error: tableErr }, current] = await Promise.all([
    sb
      .from('commander_tables')
      .select('id, table_number, table_name')
      .eq('venue_id', staff.venue_id)
      .eq('table_number', tableNumber)
      .maybeSingle(),
    readDeviceRevocationState(sb, staff.venue_id, nowMs),
  ]);

  if (tableErr) {
    console.warn('[dealer/device-token] claim_table table lookup error:', tableErr.message || tableErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Could Not Verify Venue Table' },
    });
  }
  if (!tableRow) {
    return res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: `Table ${tableNumber} Was Not Found In This Venue` },
    });
  }
  if (current.error) {
    console.warn('[dealer/device-token] claim_table revocation read error:', current.error?.message || current.error);
    return res.status(503).json({
      success: false,
      error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Verify Table Availability - Try Again' },
    });
  }

  const callerPairingId = resolveVerifiedCallerTablePairingId(req, staff.venue_id, tableNumber, current, nowMs);
  const previousTableDevice = resolveVerifiedPreviousTableDevice(req, body, staff.venue_id, tableNumber, current, nowMs);
  const activeCheck = await findActivePairedTableDevices(sb, staff.venue_id, tableNumber, current, nowMs, {
    excludePairingId: callerPairingId,
  });
  if (activeCheck.error) {
    return res.status(503).json({
      success: false,
      error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Verify Table Availability - Try Again' },
    });
  }
  if (activeCheck.devices.length > 0) {
    const holder = activeCheck.devices[0];
    return res.status(409).json({
      success: false,
      error: {
        code: 'TABLE_ALREADY_TAKEN',
        message: `Table ${tableNumber} Is Already Assigned To Another Tablet`,
        table_number: tableNumber,
        pairing_label: holder.pairing_label || null,
      },
    });
  }

  if (callerPairingId) {
    await cleanupDisplayRows(sb, staff.venue_id, { pairingId: callerPairingId });
  }

  const tableCutoff = Number(current.revoked_table_versions[String(tableNumber)]) || 0;
  const issuedAt = Math.max(nowMs, tableCutoff + 1);
  const nowIso = new Date(issuedAt).toISOString();

  let token;
  try {
    token = signDeviceCredential({
      kind: 'tablet',
      venue_id: staff.venue_id,
      table_number: tableNumber,
      version: current.version,
      issued_at: issuedAt,
      ...(callerPairingId ? { pairing_id: callerPairingId } : {}),
    });
  } catch (signErr) {
    console.warn('[dealer/device-token] claim_table signing failed:', signErr?.message || signErr);
    return res.status(500).json({
      success: false,
      error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Pair This Tablet' },
    });
  }

  const parsed = parseDeviceCredential(token, issuedAt);
  const pairingId = parsed.credential?.pairing_id || callerPairingId || crypto.randomBytes(8).toString('hex');
  const expiresAtIso = new Date(issuedAt + DEVICE_CREDENTIAL_TTL_MS).toISOString();
  const finalDeviceId = `paired-${staff.venue_id}-table-${tableNumber}-v${current.version}-${pairingId}-${issuedAt}`;

  const { error: upsertErr } = await sb
    .from('commander_table_displays')
    .upsert({
      device_id: finalDeviceId,
      venue_id: staff.venue_id,
      device_name: tableRow.table_name ? `${tableRow.table_name} Tablet` : `Table ${tableNumber} Tablet`,
      device_type: 'tablet',
      is_online: true,
      last_heartbeat: nowIso,
      config: {
        table_number: tableNumber,
        paired_at: nowIso,
        claimed_via: 'quick_claim',
      },
    }, {
      onConflict: 'device_id',
      ignoreDuplicates: false,
    });

  if (upsertErr) {
    console.warn('[dealer/device-token] claim_table display upsert error:', upsertErr.message || upsertErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Could Not Register Table Tablet Assignment' },
    });
  }

  // Post-upsert TOCTOU race guard: re-verify no concurrent tablet also claimed
  // this table during the read-then-write window. Deterministic tie-breaker:
  // earlier issued_at (or lexicographically smaller device_id) wins; loser rolls back.
  const postRaceCheck = await findActivePairedTableDevices(sb, staff.venue_id, tableNumber, current, nowMs, {
    excludePairingId: pairingId,
    excludeDeviceId: finalDeviceId,
  });
  if (!postRaceCheck.error && postRaceCheck.devices.length > 0) {
    const rival = postRaceCheck.devices.find((d) => {
      const rivalIssued = Number(d.issued_at || 0);
      if (rivalIssued > 0 && rivalIssued !== issuedAt) return rivalIssued < issuedAt;
      return String(d.device_id || '') < String(finalDeviceId);
    });
    if (rival) {
      await cleanupDisplayRows(sb, staff.venue_id, { pairingId });
      return res.status(409).json({
        success: false,
        error: {
          code: 'TABLE_ALREADY_TAKEN',
          message: `Table ${tableNumber} Was Just Claimed By Another Tablet`,
          table_number: tableNumber,
          pairing_label: rival.pairing_label || null,
        },
      });
    }
  }

  // If this physical tablet switched from another table, release its old table back to Open.
  if (previousTableDevice?.pairing_id) {
    try {
      const updatedBy = staff.linked_user_id || staff.user_id || null;
      await revokeSingleDeviceCredential(sb, staff.venue_id, previousTableDevice.pairing_id, { updatedBy });
      await syncRevokedRegistries(sb, staff.venue_id, { pairingId: previousTableDevice.pairing_id }, updatedBy);
      await cleanupDisplayRows(sb, staff.venue_id, { pairingId: previousTableDevice.pairing_id });
      broadcastTableSync({
        venueId: staff.venue_id,
        tableNumber: previousTableDevice.table_number,
        reason: 'device_revoked',
        event_type: 'device_revoked',
      });
    } catch (prevErr) {
      console.warn('[dealer/device-token] previous table release warning:', prevErr?.message || prevErr);
    }
  }

  await recordPairedDeviceBestEffort(sb, staff.venue_id, {
    pairing_id: pairingId,
    device_id: finalDeviceId,
    table_number: tableNumber,
    kind: 'tablet',
    issued_at: nowIso,
    expires_at: expiresAtIso,
    status: 'active',
  }, staff.linked_user_id || staff.user_id || null);

  await audit('tablet_table_claimed', staff, {
    kind: 'tablet',
    table_number: tableNumber,
    device_id: finalDeviceId,
    pairing_id: pairingId,
  }, req);

  broadcastTableSync({
    venueId: staff.venue_id,
    tableNumber,
    reason: 'tablet_paired',
    event_type: 'tablet_paired',
    device_id: finalDeviceId,
  });

  return res.status(200).json({
    success: true,
    data: {
      token,
      device_token: token,
      credential: token,
      pairing_id: pairingId,
      pairing_label: String(pairingId).slice(-8).toUpperCase(),
      device_id: finalDeviceId,
      kind: 'tablet',
      venue_id: staff.venue_id,
      table_number: tableNumber,
      expires_at: expiresAtIso,
    },
  });
}

const OFFLINE_TAKEOVER_STALE_MS = 5 * 60 * 1000;

async function handleTakeoverOfflineTable(req, res, { allowActiveReplace = false } = {}) {
  const manager = await guardManager(req, res);
  if (!manager) return;

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (body.venue_id !== undefined && body.venue_id !== null && String(body.venue_id).trim() !== '') {
    if (denyCrossVenue(res, manager, { venue_id: body.venue_id }, allowActiveReplace ? 'Replace Active Tablet' : 'Take Over Offline Tablet')) return;
  }

  const tableNumber = parseTableNumber(body.table_number);
  if (!Number.isInteger(tableNumber)) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required' },
    });
  }

  const sb = getSupabase();
  const nowMs = Date.now();
  const { data: displayRows, error: dispErr } = await sb
    .from('commander_table_displays')
    .select('id, device_id, is_online, last_heartbeat, config')
    .eq('venue_id', manager.venue_id)
    .eq('device_type', 'tablet')
    .limit(500);

  if (dispErr) {
    console.warn('[dealer/device-token] takeover_offline display check error:', dispErr.message || dispErr);
    return res.status(503).json({
      success: false,
      error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Verify Tablet Status - Try Again' },
    });
  }

  const matchingRows = (Array.isArray(displayRows) ? displayRows : []).filter((row) => {
    const cfgTable = Number(row?.config?.table_number);
    const parsed = parseHeartbeatDeviceId(row?.device_id);
    const tNum = Number.isInteger(cfgTable) && cfgTable > 0 ? cfgTable : parsed?.table_number;
    return Number(tNum) === tableNumber;
  });

  const recentlyOnline = matchingRows.find((row) => {
    if (row?.is_online === false) return false;
    const hbMs = row?.last_heartbeat ? new Date(row.last_heartbeat).getTime() : NaN;
    return Number.isFinite(hbMs) && (nowMs - hbMs) < OFFLINE_TAKEOVER_STALE_MS;
  });

  if (recentlyOnline && body.force !== true && !allowActiveReplace) {
    return res.status(409).json({
      success: false,
      error: {
        code: 'TABLE_ONLINE_ACTIVE',
        message: `Table ${tableNumber} Tablet Is Still Online - Unlock Or Unpair It First`,
        table_number: tableNumber,
      },
    });
  }

  const updatedBy = manager.linked_user_id || manager.user_id || null;
  const revoked = await revokeTableDeviceCredentials(sb, manager.venue_id, tableNumber, { updatedBy });
  if (revoked.error) {
    console.warn('[dealer/device-token] takeover_offline revoke failed:', revoked.error?.message || revoked.error);
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Could Not Release Existing Tablet - Try Again' },
    });
  }
  await syncRevokedRegistries(sb, manager.venue_id, { tableNumber, cutoff: revoked.revoked_before_ms }, updatedBy);
  await cleanupDisplayRows(sb, manager.venue_id, { tableNumber, cutoff: revoked.revoked_before_ms });
  broadcastTableSync({
    venueId: manager.venue_id,
    tableNumber,
    reason: 'device_revoked',
    event_type: 'device_revoked',
    scope: 'table',
  });
  await audit(
    allowActiveReplace ? 'tablet_active_replaced' : 'tablet_offline_takeover',
    manager,
    { table_number: tableNumber, active_replace: allowActiveReplace },
    req
  );

  return await handleClaimTable(req, res);
}

async function handleFleetPowerMode(req, res) {
  const sb = getSupabase();
  const caller = await resolveTableTabletCaller(req, res, sb, { allowDevice: false });
  if (!caller.ok) return;
  const staff = caller.staff;
  if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Fleet Power Mode')) return;

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (body.venue_id !== undefined && body.venue_id !== null && String(body.venue_id).trim() !== '') {
    if (denyCrossVenue(res, staff, { venue_id: body.venue_id }, 'Fleet Power Mode')) return;
  }

  const mode = String(body.mode || '').trim().toLowerCase();
  if (!VALID_POWER_MODES.has(mode)) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Power Mode Must Be Dim Or Wake' },
    });
  }

  let tableNumbers = null;
  if (body.table_numbers !== undefined) {
    if (!Array.isArray(body.table_numbers)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Table Numbers Must Be A List' },
      });
    }
    if (body.table_numbers.length === 0) {
      // An explicitly empty target list never means the entire venue.
      return res.status(200).json({ success: true, data: {mode, count: 0, table_numbers: []} });
    }
    const seen = new Set();
    const parsed = [];
    for (const rawNum of body.table_numbers) {
      const n = parseTableNumber(rawNum);
      if (!Number.isInteger(n)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'All Table Numbers Must Be Valid Integers' },
        });
      }
      if (!seen.has(n)) {
        seen.add(n);
        parsed.push(n);
      }
    }
    if (parsed.length > FLEET_POWER_MAX_TABLES) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: `At Most ${FLEET_POWER_MAX_TABLES} Tables Allowed` },
      });
    }
    tableNumbers = parsed.sort((a, b) => a - b);
  }

  const nowIso = new Date().toISOString();
  const updatedBy = staff.linked_user_id || staff.user_id || null;

  let count = tableNumbers ? tableNumbers.length : 0;
  let shouldBroadcast = true;

  if (!tableNumbers || (mode === 'dim' && body.idle_only === true)) {
    if (mode === 'dim') {
      // The floor list can be stale. Narrow it to tables that are still idle.
      const requested = tableNumbers && new Set(tableNumbers);
      const [tablesResp, gamesResp] = await Promise.all([
        sb
          .from('commander_tables')
          .select('id, table_number, status')
          .eq('venue_id', staff.venue_id)
          .limit(FLEET_POWER_MAX_TABLES),
        sb
          .from('commander_games')
          .select('table_id, status')
          .eq('venue_id', staff.venue_id)
          .in('status', ['waiting', 'running', 'breaking'])
          .limit(FLEET_POWER_MAX_TABLES + 1),
      ]);
      if (tablesResp.error || gamesResp.error || !Array.isArray(tablesResp.data) || !Array.isArray(gamesResp.data) || gamesResp.data.length > FLEET_POWER_MAX_TABLES) {
        console.warn('[dealer/device-token] fleet_power_mode idle lookup error:', {
          tablesErr: tablesResp.error?.message || null,
          gamesErr: gamesResp.error?.message || null,
        });
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Could Not Determine Idle Tables For Dim Mode' },
        });
      }
      const activeGameTableIds = new Set(
        (Array.isArray(gamesResp.data) ? gamesResp.data : [])
          .map((g) => (g?.table_id != null ? String(g.table_id) : null))
          .filter(Boolean)
      );
      const idleTableNumbers = (Array.isArray(tablesResp.data) ? tablesResp.data : [])
        .filter((t) => {
          const st = String(t?.status || '').trim().toLowerCase();
          if (st === 'in_use') return false;
          if (t?.id != null && activeGameTableIds.has(String(t.id))) return false;
          const num = Number(t?.table_number);
          return Number.isInteger(num) && num > 0 && (!requested || requested.has(num));
        })
        .map((t) => Number(t.table_number))
        .sort((a, b) => a - b);

      tableNumbers = idleTableNumbers;
      count = idleTableNumbers.length;
      shouldBroadcast = idleTableNumbers.length > 0;
    } else {
      const { data: venueTables, error: venueTablesErr } = await sb
        .from('commander_tables')
        .select('table_number')
        .eq('venue_id', staff.venue_id)
        .limit(200);
      if (venueTablesErr) {
        console.warn('[dealer/device-token] fleet_power_mode table count warning:', venueTablesErr.message || venueTablesErr);
      }
      count = Array.isArray(venueTables) ? venueTables.length : 0;
    }
  }

  const powerState = {
    mode,
    table_numbers: tableNumbers,
    updated_at: nowIso,
    updated_by: staff.display_name || staff.name || staff.role || 'Staff',
  };

  const saved = await setDeskKey(sb, {
    venueId: staff.venue_id,
    path: ['tc_config', 'fleet_power_mode'],
    value: powerState,
    updatedBy,
  });
  if (saved.error) {
    console.warn('[dealer/device-token] fleet_power_mode save error:', saved.error?.message || saved.error);
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Could Not Save Tablet Power Mode' },
    });
  }

  if (shouldBroadcast) {
    const broadcastPower = (batch) => broadcastTableSync({
      venueId: staff.venue_id,
      tableNumber: batch?.length === 1 ? batch[0] : null,
      reason: `fleet_power_mode:${mode}`,
      event_type: 'fleet_power_mode',
      mode,
      table_numbers: batch,
    });
    if (!tableNumbers) {
      broadcastPower(null);
    } else {
      for (let i = 0; i < tableNumbers.length; i += POWER_BROADCAST_BATCH_SIZE) {
        broadcastPower(tableNumbers.slice(i, i + POWER_BROADCAST_BATCH_SIZE));
      }
    }
  }

  await audit('fleet_power_mode', staff, {
    mode,
    table_numbers: tableNumbers,
    count,
    updated_at: nowIso,
  }, req);

  return res.status(200).json({
    success: true,
    data: {
      mode,
      count,
      table_numbers: tableNumbers,
      updated_at: nowIso,
    },
  });
}

async function handleDelete(req, res) {
  const manager = await guardManager(req, res);
  if (!manager) return;

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const query = req.query && typeof req.query === 'object' ? req.query : {};
  // A targetless DELETE means every device in this room. Never downgrade a
  // malformed or contradictory single-device request to a broader scope.
  const hasDevice = Object.hasOwn(body, 'device_id') || Object.hasOwn(query, 'device_id');
  const hasTable = Object.hasOwn(body, 'table_number') || Object.hasOwn(query, 'table_number');
  const rawDeviceId = body.device_id ?? query.device_id ?? null;
  const rawTableNumber = body.table_number ?? query.table_number ?? null;
  const invalidBody = req.body !== undefined && req.body !== ''
    && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body));
  const allDevices = body.unpair_all === true && Object.hasOwn(body, 'venue_id')
    && !hasDevice && !hasTable && !Object.keys(query).length;
  const invalidTarget = [body, query].some((source) =>
    (Object.hasOwn(source, 'device_id') && !extractPairingId(source.device_id))
    || (Object.hasOwn(source, 'table_number') && !Number.isInteger(parseTableNumber(source.table_number)))
    || Object.keys(source).some(k => !['device_id', 'table_number', 'venue_id'].includes(k) && !(allDevices && k === 'unpair_all'))
  );
  if (invalidBody || invalidTarget
      || (body.device_id && query.device_id && body.device_id !== query.device_id)
      || (body.table_number && query.table_number && Number(body.table_number) !== Number(query.table_number))
      || (!hasDevice && !hasTable && !allDevices && (Object.keys(body).length || Object.keys(query).length))) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid Or Conflicting Unpair Target' },
    });
  }
  for (const source of [body, query]) {
    if (Object.hasOwn(source, 'venue_id') && denyCrossVenue(res, manager, source, 'Paired Devices')) return;
  }
  if (isClubJaqkProtectedDemoMutation(req, manager, manager.venue_id)) {
    return res.status(403).json({
      success: false,
      code: 'DEMO_PROTECTED',
      demo_protected: true,
      error: {
        code: 'DEMO_PROTECTED',
        message: 'Revoking Or Unpairing Sample Floor Devices Is Disabled In Shared 24/7 Demo Mode.',
      },
    });
  }
  const updatedBy = manager.linked_user_id || manager.user_id || null;
  const sb = getSupabase();

  // 1. Single-tablet revocation by pairing ID / display device_id
  if (hasDevice) {
    const pairingId = extractPairingId(rawDeviceId);
    const hb = parseHeartbeatDeviceId(rawDeviceId);
    const optionalTable = parseTableNumber(rawTableNumber);
    if (hb && hasTable && hb.table_number !== optionalTable) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Device Table Does Not Match Source Table' },
      });
    }
    let resolvedTable = Number.isInteger(optionalTable) ? optionalTable : (hb?.table_number ?? null);
    if (resolvedTable === null) {
      resolvedTable = await resolveDeviceTableNumber(sb, manager.venue_id, {
        pairingId,
        rawDeviceId: String(rawDeviceId),
      });
    }

    const revoked = await revokeSingleDeviceCredential(sb, manager.venue_id, pairingId, { updatedBy });
    if (revoked.error) {
      console.warn('[dealer/device-token] single device revoke failed:', revoked.error?.message || revoked.error);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Could Not Revoke This Tablet - Nothing Was Changed, Try Again' },
      });
    }
    await syncRevokedRegistries(sb, manager.venue_id, {
      pairingId: revoked.device_id,
      rawDeviceId: String(rawDeviceId),
    }, updatedBy);
    await cleanupDisplayRows(sb, manager.venue_id, { pairingId: revoked.device_id });
    broadcastTableSync({
      venueId: manager.venue_id,
      tableNumber: resolvedTable,
      reason: 'device_revoked',
      event_type: 'device_revoked',
      device_id: revoked.device_id,
      scope: 'device',
    });
    await audit('revoke_single_device', manager, {
      device_id: revoked.device_id,
      table_number: resolvedTable,
      revoked_at: revoked.revoked_at,
    }, req);
    return res.status(200).json({
      success: true,
      data: {
        revoked: true,
        scope: 'device',
        device_id: revoked.device_id,
        table_number: resolvedTable,
        revoked_at: revoked.revoked_at,
      },
    });
  }

  // 2. Per-table revocation (only that table's tablets; other tables stay paired)
  if (hasTable) {
    const tableNum = parseTableNumber(rawTableNumber);
    const revoked = await revokeTableDeviceCredentials(sb, manager.venue_id, tableNum, { updatedBy });
    if (revoked.error) {
      console.warn('[dealer/device-token] table revoke failed:', revoked.error?.message || revoked.error);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Could Not Revoke Table Tablets - Nothing Was Changed, Try Again' },
      });
    }
    const target = { tableNumber: tableNum, cutoff: revoked.revoked_before_ms };
    await syncRevokedRegistries(sb, manager.venue_id, target, updatedBy);
    await cleanupDisplayRows(sb, manager.venue_id, target);
    broadcastTableSync({
      venueId: manager.venue_id,
      tableNumber: tableNum,
      reason: 'device_revoked',
      event_type: 'device_revoked',
      device_id: null,
      scope: 'table',
    });
    await audit('revoke_table_device', manager, {
      table_number: tableNum,
      revoked_before_ms: revoked.revoked_before_ms,
    }, req);
    return res.status(200).json({
      success: true,
      data: {
        revoked: true,
        scope: 'table',
        table_number: tableNum,
        revoked_before_ms: revoked.revoked_before_ms,
      },
    });
  }

  // 3. Room-wide revocation (unchanged behavior + clean up stale display rows)
  const raised = await raiseDeviceCredentialVersion(sb, manager.venue_id);
  if (raised.error) {
    console.warn('[dealer/device-token] unpair failed:', raised.error?.message || raised.error);
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Could Not Unpair Devices - Nothing Was Changed, Try Again' },
    });
  }
  await cleanupDisplayRows(sb, manager.venue_id, { all: true });
  broadcastTableSync({
    venueId: manager.venue_id,
    tableNumber: null,
    reason: 'device_revoked',
    event_type: 'device_revoked',
    device_id: null,
    scope: 'venue',
    all_devices: true,
  });
  await audit('device_credentials_revoked', manager, { version: raised.version }, req);
  return res.status(200).json({ success: true, data: { unpaired: true, version: raised.version } });
}

async function handlePatch(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const action = String(body.action || '').trim().toLowerCase();
  if (action === 'heartbeat') return await handleHeartbeat(req, res);
  if (action === 'fleet_power_mode') return await handleFleetPowerMode(req, res);
  if (action === 'fleet_pairing_sheet') return await handleFleetPairingSheet(req, res);

  const staff = await guardStaff(req, res);
  if (!staff) return;
  if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Tablet Fleet Actions')) return;
  if (Object.hasOwn(body, 'venue_id') && denyCrossVenue(res, staff, body, 'Tablet Fleet Actions')) return;

  const updatedBy = staff.linked_user_id || staff.user_id || null;
  const sb = getSupabase();

  if (action === 'resync_fleet') {
    const rawTable = body.table_number;
    const optTable = (rawTable !== undefined && rawTable !== null && String(rawTable).trim() !== '')
      ? parseTableNumber(rawTable)
      : null;
    if (optTable !== null && !Number.isInteger(optTable)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required' },
      });
    }
    const reloadIdle = body.reload_idle === true;
    broadcastTableSync({
      venueId: staff.venue_id,
      tableNumber: optTable,
      reason: 'fleet_resync',
      reloadIdle,
    });
    await audit('tablet_fleet_resynced', staff, { table_number: optTable, reload_idle: reloadIdle }, req);
    return res.status(200).json({
      success: true,
      data: { resynced: true, table_number: optTable, reload_idle: reloadIdle, timestamp: new Date().toISOString() },
    });
  }

  if (action === 'set_asset_tag') {
    const tableNum = parseTableNumber(body.table_number);
    if (!Number.isInteger(tableNum)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required For Asset Tag' },
      });
    }
    const cleanTag = String(body.asset_tag || '').trim().slice(0, 40);
    const current = await readDeviceRevocationState(sb, staff.venue_id);
    const existingTags = (current.row?.desk_customization?.tc_config?.tablet_asset_tags && typeof current.row.desk_customization.tc_config.tablet_asset_tags === 'object')
      ? { ...current.row.desk_customization.tc_config.tablet_asset_tags }
      : {};
    if (cleanTag) {
      existingTags[String(tableNum)] = cleanTag;
    } else {
      delete existingTags[String(tableNum)];
    }
    await setDeskKey(sb, {
      venueId: staff.venue_id,
      path: ['tc_config', 'tablet_asset_tags'],
      value: existingTags,
      updatedBy,
    });
    await audit('tablet_asset_tag_updated', staff, { table_number: tableNum, asset_tag: cleanTag || null }, req);
    return res.status(200).json({
      success: true,
      data: { table_number: tableNum, asset_tag: cleanTag || null, asset_tags: existingTags },
    });
  }

  if (action === 'set_dim_schedule') {
    const rawSched = body.schedule && typeof body.schedule === 'object' ? body.schedule : {};
    const clampLvl = (v, fb) => (Number(v) === 50 || Number(v) === 75 || Number(v) === 100 ? Number(v) : fb);
    const clampHr = (v, fb) => (Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 23 ? Number(v) : fb);
    const schedule = {
      enabled: rawSched.enabled === true,
      dayStartHour: clampHr(rawSched.dayStartHour, 8),
      eveningStartHour: clampHr(rawSched.eveningStartHour, 19),
      overnightStartHour: clampHr(rawSched.overnightStartHour, 0),
      dayLevel: clampLvl(rawSched.dayLevel, 100),
      eveningLevel: clampLvl(rawSched.eveningLevel, 75),
      overnightLevel: clampLvl(rawSched.overnightLevel, 50),
      updated_at: new Date().toISOString(),
    };
    await setDeskKey(sb, {
      venueId: staff.venue_id,
      path: ['tc_config', 'tablet_dim_schedule'],
      value: schedule,
      updatedBy,
    });
    broadcastTableSync({
      venueId: staff.venue_id,
      tableNumber: null,
      reason: 'dim_schedule_updated',
    });
    await audit('tablet_dim_schedule_updated', staff, { schedule }, req);
    return res.status(200).json({ success: true, data: { schedule } });
  }

  if (action === 'sleep_fleet' || action === 'wake_fleet') {
    const isSleep = action === 'sleep_fleet';
    const mode = isSleep ? 'dim' : 'wake';
    await setDeskKey(sb, {
      venueId: staff.venue_id,
      path: ['tc_config', 'fleet_power_mode'],
      value: { mode, updated_at: new Date().toISOString(), by: staff.display_name || staff.id || null },
      updatedBy,
    });
    broadcastTableSync({
      venueId: staff.venue_id,
      tableNumber: null,
      reason: isSleep ? 'fleet_sleep' : 'fleet_wake',
    });
    await audit(isSleep ? 'tablet_fleet_sleep' : 'tablet_fleet_wake', staff, { mode }, req);
    return res.status(200).json({
      success: true,
      data: { mode, action, timestamp: new Date().toISOString() },
    });
  }

  if (action === 'ping') {
    const tableNum = parseTableNumber(body.table_number);
    if (!Number.isInteger(tableNum)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required To Ping A Tablet' },
      });
    }
    const pairingId = extractPairingId(body.device_id);
    if (Object.hasOwn(body, 'device_id') && !pairingId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Device ID Is Required' },
      });
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    let savedPing = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await readDeviceRevocationState(sb, staff.venue_id, nowMs);
      if (current.error) {
        return res.status(503).json({
          success: false,
          error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Ping Tablet - Try Again' },
        });
      }
      const prevPings = current.row?.desk_customization?.tc_config?.tablet_pings;
      const nextPings = {};
      if (prevPings && typeof prevPings === 'object' && !Array.isArray(prevPings)) {
        for (const [k, v] of Object.entries(prevPings)) {
          const ts = Date.parse(String(v?.ping_requested_at || ''));
          if (Number.isFinite(ts) && nowMs - ts <= PING_TTL_MS) {
            nextPings[k] = v;
          }
        }
      }
      const pingEntry = {
        table_number: tableNum,
        device_id: pairingId,
        ping_requested_at: nowIso,
        requested_by: staff.display_name || staff.name || staff.role || 'Staff',
        requested_by_id: staff.id || null,
      };
      nextPings[String(tableNum)] = pingEntry;

      const saved = await patchDeskKeyIfUnchanged(sb, {
        venueId: staff.venue_id,
        readRow: current.row,
        path: ['tc_config', 'tablet_pings'],
        value: nextPings,
        updatedBy,
      });
      if (saved.conflict) continue;
      if (saved.error) {
        console.warn('[dealer/device-token] ping save failed:', saved.error?.message || saved.error);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Could Not Record Tablet Ping - Try Again' },
        });
      }
      savedPing = pingEntry;
      break;
    }

    if (!savedPing) {
      return res.status(409).json({
        success: false,
        error: { code: 'DESK_CHANGED', message: 'Another Change Was Saved At The Same Time - Please Try Again' },
      });
    }

    await audit('ping_table_tablet', staff, {
      table_number: tableNum,
      device_id: pairingId,
      ping_requested_at: nowIso,
    }, req);

    broadcastTableSync({
      venueId: staff.venue_id,
      tableNumber: tableNum,
      reason: 'tablet_ping',
      event_type: 'tablet_ping',
      device_id: pairingId || null,
    });

    return res.status(200).json({
      success: true,
      data: {
        action: 'ping',
        table_number: tableNum,
        device_id: pairingId,
        ping_requested_at: nowIso,
      },
    });
  }

  if (action === 'reassign' || action === 'reassign_tablet') {
    const toTable = parseTableNumber(body.to_table);
    if (!Number.isInteger(toTable)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Destination Table Number Is Required' },
      });
    }
    const rawFrom = body.from_table;
    const fromTable = rawFrom !== undefined && rawFrom !== null && rawFrom !== '' ? parseTableNumber(rawFrom) : null;
    if (fromTable !== null && !Number.isInteger(fromTable)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Source Table Number Is Required' },
      });
    }
    const rawDeviceId = typeof body.device_id === 'string' ? body.device_id.trim() : '';
    const pairingId = extractPairingId(rawDeviceId);
    if (Object.hasOwn(body, 'device_id') && !pairingId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Device ID Is Required' },
      });
    }
    if (!pairingId && fromTable === null) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Device ID Or Source Table Number Is Required To Reassign' },
      });
    }
    if (fromTable !== null && fromTable === toTable) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Source And Destination Tables Must Differ' },
      });
    }

    // Reassigning revokes the prior tablet/table pairing and mints a replacement single-use pairing code,
    // so enforce the venue's `revoke_tablets` floor permission and verify the destination table exists.
    if (!(await enforceVenueFloorPermission(sb, res, staff, 'revoke_tablets', 'Reassigning Table Tablets'))) return;

    const { data: destTableRow, error: destTableErr } = await sb
      .from('commander_tables')
      .select('id, table_number, table_name')
      .eq('venue_id', staff.venue_id)
      .eq('table_number', toTable)
      .maybeSingle();
    if (destTableErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Could Not Verify Destination Table' },
      });
    }
    if (!destTableRow) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Destination Table Not Found In This Venue' },
      });
    }

    // 1. Resolve prior table before revoking/deleting display rows so broadcast carries table_number
    //    and same-table reassignment is rejected even when only device_id was supplied.
    const parsedOldHb = rawDeviceId ? parseHeartbeatDeviceId(rawDeviceId) : null;
    if (
      parsedOldHb?.table_number != null
      && (
        parsedOldHb.table_number === toTable
        || (fromTable !== null && parsedOldHb.table_number !== fromTable)
      )
    ) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsedOldHb.table_number === toTable
            ? 'Source And Destination Tables Must Differ'
            : 'Device Table Does Not Match Source Table',
        },
      });
    }
    let revokeTargetTable = fromTable !== null ? fromTable : (parsedOldHb?.table_number ?? null);
    if (revokeTargetTable === null && pairingId) {
      revokeTargetTable = await resolveDeviceTableNumber(sb, staff.venue_id, {
        pairingId,
        rawDeviceId,
      });
    }
    if (revokeTargetTable !== null && revokeTargetTable === toTable) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Source And Destination Tables Must Differ' },
      });
    }

    // 2. Revoke the old pairing first (fail closed before minting replacement pairing code)
    let revokedDeviceId = null;
    if (pairingId) {
      const revoked = await revokeSingleDeviceCredential(sb, staff.venue_id, pairingId, { updatedBy });
      if (revoked.error) {
        console.warn('[dealer/device-token] reassign revoke failed:', revoked.error?.message || revoked.error);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Could Not Revoke Prior Pairing - Nothing Was Reassigned' },
        });
      }
      revokedDeviceId = revoked.device_id;
      await syncRevokedRegistries(sb, staff.venue_id, { pairingId: revokedDeviceId, rawDeviceId }, updatedBy);
      await cleanupDisplayRows(sb, staff.venue_id, { pairingId: revokedDeviceId });
    } else {
      const revoked = await revokeTableDeviceCredentials(sb, staff.venue_id, fromTable, { updatedBy });
      if (revoked.error) {
        console.warn('[dealer/device-token] reassign table revoke failed:', revoked.error?.message || revoked.error);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Could Not Revoke Prior Table Pairing - Nothing Was Reassigned' },
        });
      }
      const target = { tableNumber: fromTable, cutoff: revoked.revoked_before_ms };
      await syncRevokedRegistries(sb, staff.venue_id, target, updatedBy);
      await cleanupDisplayRows(sb, staff.venue_id, target);
    }

    // 3. Read fresh revocation state & mint a 15-minute single-use pairing_code + pairing_url for to_table
    //    (pre-seeding commander_table_displays with pairing_pending: true, never an unredeemed paired_devices entry).
    const current = await readDeviceRevocationState(sb, staff.venue_id);
    if (current.error) {
      return res.status(503).json({
        success: false,
        error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Issue Replacement Pairing Code - Try Again' },
      });
    }
    const destCutoff = Number(current.revoked_table_versions[String(toTable)]) || 0;
    const issuedAt = Math.max(Date.now(), destCutoff + 1);
    const newNonce = crypto.randomBytes(8).toString('hex');
    const newDeviceId = `paired-${staff.venue_id}-table-${toTable}-v${current.version}-${newNonce}-${issuedAt}`;
    const expiresAtIso = new Date(issuedAt + PAIRING_CODE_TTL_MS).toISOString();

    let pairingCode;
    try {
      pairingCode = signPairingCode({
        deviceId: newDeviceId,
        venueId: staff.venue_id,
        tableNumber: toTable,
        version: current.version,
        ttlSeconds: PAIRING_CODE_TTL_SECONDS,
        nonce: newNonce,
        now: issuedAt,
      });
    } catch (signErr) {
      console.warn('[dealer/device-token] reassign pairing code signing failed:', signErr?.message || signErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Pair Replacement Tablet' },
      });
    }

    const pairingUrl = `/commander/tablet/${toTable}?venue=${encodeURIComponent(String(staff.venue_id))}&pair=${encodeURIComponent(pairingCode)}`;
    const { error: seedErr } = await sb
      .from('commander_table_displays')
      .upsert({
        device_id: newDeviceId,
        venue_id: staff.venue_id,
        device_name: destTableRow.table_name ? `${destTableRow.table_name} Tablet` : `Table ${toTable} Tablet`,
        device_type: 'tablet',
        is_online: false,
        last_heartbeat: null,
        config: {
          pairing_pending: true,
          pairing_nonce: newNonce,
          pairing_expires_at: expiresAtIso,
          table_number: toTable,
          reassigned_from_table: revokeTargetTable,
        },
      }, { onConflict: 'device_id', ignoreDuplicates: false });

    if (seedErr) {
      console.warn('[dealer/device-token] reassign pending display seed error:', seedErr.message || seedErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Could Not Register Replacement Tablet Pairing' },
      });
    }

    broadcastReassignedDeviceRevoke({
      venueId: staff.venue_id,
      fromTable: revokeTargetTable,
      toTable,
      deviceId: revokedDeviceId || null,
    });

    await audit('reassign_table_tablet', staff, {
      device_id: revokedDeviceId || newNonce,
      revoked_device_id: revokedDeviceId,
      new_pairing_id: newNonce,
      new_device_id: newDeviceId,
      from_table: fromTable ?? revokeTargetTable,
      to_table: toTable,
      reassigned_to_table: toTable,
      table_number: toTable,
    }, req);

    return res.status(200).json({
      success: true,
      data: {
        action: 'reassign',
        revoked_device_id: revokedDeviceId,
        from_table: fromTable ?? revokeTargetTable,
        to_table: toTable,
        reassigned_to_table: toTable,
        table_number: toTable,
        venue_id: staff.venue_id,
        device_id: newDeviceId,
        pairing_id: newNonce,
        pairing_code: pairingCode,
        pairing_url: pairingUrl,
        qr_url: pairingUrl,
        expires_at: expiresAtIso,
        expires_in_seconds: PAIRING_CODE_TTL_SECONDS,
      },
    });
  }

  return res.status(400).json({
    success: false,
    error: { code: 'VALIDATION_ERROR', message: 'Action Must Be Ping Or Reassign' },
  });
}

// Auth: STAFF (GET/POST), DEVICE (heartbeat), SIGNED_PAIRING_CODE (redeem_pairing_code), SUPERVISOR (PATCH/fleet ops), MANAGER (DELETE). The room is the session's room.
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'DELETE' && req.method !== 'PATCH') {
      res.setHeader('Allow', ['GET', 'POST', 'DELETE', 'PATCH']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const postAction = req.method === 'POST' ? String(body.action || '').trim().toLowerCase() : '';
    const rateLimitTier = req.method === 'GET'
      ? LIMITS.read
      : postAction === 'redeem_pairing_code'
        ? (LIMITS.auth || LIMITS.write)
        : LIMITS.write;
    if (!applyRateLimit(req, res, rateLimitTier)) return;

    if (req.method === 'GET') return await handleGet(req, res);
    if (req.method === 'DELETE') return await handleDelete(req, res);
    if (req.method === 'PATCH') return await handlePatch(req, res);

    if (postAction === 'heartbeat') return await handleHeartbeat(req, res);
    if (postAction === 'fleet_pairing_sheet') return await handleFleetPairingSheet(req, res);
    if (postAction === 'redeem_pairing_code') return await handleRedeemPairingCode(req, res);
    if (postAction === 'fleet_power_mode') return await handleFleetPowerMode(req, res);
    if (postAction === 'claim_table') return await handleClaimTable(req, res);
    if (postAction === 'takeover_offline') return await handleTakeoverOfflineTable(req, res);
    if (postAction === 'replace_active') return await handleTakeoverOfflineTable(req, res, { allowActiveReplace: true });
    if (postAction === 'rotate_table_qr') {
      const manager = await guardManager(req, res);
      if (!manager) return;
      if (Object.hasOwn(body, 'venue_id') && denyCrossVenue(res, manager, body, 'Rotate Table QR')) return;
      if (isClubJaqkProtectedDemoMutation(req, manager, manager.venue_id)) {
        return res.status(403).json({
          success: false,
          code: 'DEMO_PROTECTED',
          demo_protected: true,
          error: {
            code: 'DEMO_PROTECTED',
            message: 'Rotating Sample Table Tablet QR Codes Is Disabled In Shared 24/7 Demo Mode.',
          },
        });
      }
      const tableNum = parseTableNumber(body.table_number);
      if (!Number.isInteger(tableNum)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required To Rotate QR' },
        });
      }
      const sb = getSupabase();
      const { data: tableRow, error: tableErr } = await sb
        .from('commander_tables')
        .select('id, table_number, table_name')
        .eq('venue_id', manager.venue_id)
        .eq('table_number', tableNum)
        .maybeSingle();
      if (tableErr) {
        console.warn('[dealer/device-token] rotate_table_qr table read error:', tableErr.message || tableErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Could Not Verify Table For QR Rotation' },
        });
      }
      if (!tableRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: `Table ${tableNum} Does Not Exist In This Room` },
        });
      }

      const updatedBy = manager?.linked_user_id || manager?.user_id || null;
      const nowMs = Date.now();
      const revokeRes = await revokeTableDeviceCredentials(sb, manager.venue_id, tableNum, { now: nowMs, updatedBy });
      if (revokeRes?.error) {
        return res.status(500).json({
          success: false,
          error: { code: 'REVOKE_FAILED', message: 'Could Not Revoke Prior Table QR' },
        });
      }

      const revokeTarget = { tableNumber: tableNum, cutoff: revokeRes.revoked_before_ms };
      await syncRevokedRegistries(sb, manager.venue_id, revokeTarget, updatedBy);
      await cleanupDisplayRows(sb, manager.venue_id, revokeTarget);

      const revState = await readDeviceRevocationState(sb, manager.venue_id);
      if (revState.error) {
        return res.status(503).json({
          success: false,
          error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Verify Device Registry - Try Again' },
        });
      }

      const issuedAt = Math.max(nowMs + 1, Number(revokeRes?.revoked_before_ms || 0) + 1);
      const tableCutoff = Number(revState.revoked_table_versions?.[String(tableNum)]) || 0;
      const mintNowMs = Math.max(issuedAt, Date.now(), tableCutoff + 1);
      const pairingNonce = crypto.randomBytes(8).toString('hex');
      const currentVersion = Number(revState.version) || 0;
      const rotatedDeviceId = `paired-${manager.venue_id}-table-${tableNum}-v${currentVersion}-${pairingNonce}-${mintNowMs}`;
      let pairingCode;
      try {
        pairingCode = signPairingCode({
          deviceId: rotatedDeviceId,
          venueId: manager.venue_id,
          tableNumber: tableNum,
          version: currentVersion,
          ttlSeconds: PAIRING_CODE_TTL_SECONDS,
          nonce: pairingNonce,
          now: mintNowMs,
        });
      } catch (signErr) {
        console.warn('[dealer/device-token] rotate_table_qr signing failed:', signErr?.message || signErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Sign Rotated Table QR' },
        });
      }
      const expiresAt = new Date(mintNowMs + PAIRING_CODE_TTL_MS).toISOString();
      const pairingUrl = `/commander/tablet/${tableNum}?venue=${encodeURIComponent(String(manager.venue_id))}&pair=${encodeURIComponent(pairingCode)}`;
      const pairingLabel = `T${String(tableNum).padStart(2, '0')}-${pairingNonce.slice(0, 4).toUpperCase()}`;

      const { error: seedErr } = await sb
        .from('commander_table_displays')
        .upsert({
          device_id: rotatedDeviceId,
          venue_id: manager.venue_id,
          device_name: tableRow.table_name ? `${tableRow.table_name} Tablet` : `Table ${tableNum} Tablet`,
          device_type: 'tablet',
          is_online: false,
          last_heartbeat: null,
          config: {
            pairing_pending: true,
            pairing_nonce: pairingNonce,
            pairing_expires_at: expiresAt,
            table_number: tableNum,
            rotated_at: new Date(mintNowMs).toISOString(),
          },
        }, { onConflict: 'device_id', ignoreDuplicates: false });

      if (seedErr) {
        console.warn('[dealer/device-token] rotate_table_qr display seed failed:', seedErr.message || seedErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Could Not Register Rotated Table Pairing' },
        });
      }

      broadcastTableSync({
        venueId: manager.venue_id,
        tableNumber: tableNum,
        reason: 'device_revoked',
        event_type: 'device_revoked',
      });

      await audit('tablet_qr_rotated', manager, {
        table_number: tableNum,
        device_id: rotatedDeviceId,
        pairing_id: pairingNonce,
      }, req);
      return res.status(200).json({
        success: true,
        data: {
          table_number: tableNum,
          venue_id: manager.venue_id,
          device_id: rotatedDeviceId,
          pairing_id: pairingNonce,
          pairing_label: pairingLabel,
          pairing_code: pairingCode,
          pairing_url: pairingUrl,
          qr_url: pairingUrl,
          expires_at: expiresAt,
          expires_in_seconds: PAIRING_CODE_TTL_SECONDS,
          rotated: true,
        },
      });
    }
    if (postAction === 'send_health_digest') {
      const manager = await guardManager(req, res);
      if (!manager) return;
      if (Object.hasOwn(body, 'venue_id') && denyCrossVenue(res, manager, body, 'Fleet Health Digest')) return;
      const summary = String(body.summary || '').trim().slice(0, 1500);
      const counts = body.counts && typeof body.counts === 'object' ? body.counts : {};
      // This action's only durable effect is the audit entry. A missing
      // receipt cannot be treated as an optional audit failure here.
      const receipt = await audit('tablet_health_digest', manager, { summary, counts }, req);
      if (!receipt) {
        return res.status(503).json({
          success: false,
          error: { code: 'DIGEST_UNCONFIRMED', message: 'Could Not Confirm The Health Digest In The Log' },
        });
      }
      return res.status(200).json({
        success: true,
        data: { recorded: true, timestamp: new Date().toISOString(), counts },
      });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (Object.hasOwn(body, 'action') && postAction !== 'pair') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Unknown Device Action' },
      });
    }
    const kind = typeof body.kind === 'string' && body.kind ? body.kind.trim().toLowerCase() : 'tablet';
    if (!['tablet', 'kiosk'].includes(kind)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Device Kind Must Be Tablet Or Kiosk' },
      });
    }
    let tableNumber = null;
    if (kind === 'tablet') {
      tableNumber = parseTableNumber(body.table_number);
      if (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > 9999) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required To Pair A Tablet' },
        });
      }
    }

    const sb = getSupabase();
    const current = await readDeviceRevocationState(sb, staff.venue_id);
    if (current.error) {
      console.warn('[dealer/device-token] version read failed:', current.error?.message || current.error);
      return res.status(503).json({
        success: false,
        error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Pair This Device - Try Again' },
      });
    }

    const tableCutoff = tableNumber !== null ? (Number(current.revoked_table_versions[String(tableNumber)]) || 0) : 0;
    const issuedAt = Math.max(Date.now(), tableCutoff + 1);
    let token;
    try {
      token = signDeviceCredential({
        kind,
        venue_id: staff.venue_id,
        table_number: tableNumber,
        version: current.version,
        issued_at: issuedAt,
      });
    } catch (signErr) {
      console.warn('[dealer/device-token] signing failed:', signErr?.message || signErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Pair This Device' },
      });
    }

    const parsed = parseDeviceCredential(token, issuedAt);
    const pairingId = parsed.credential?.pairing_id || null;
    const expiresAtIso = new Date(issuedAt + DEVICE_CREDENTIAL_TTL_MS).toISOString();

    if (kind === 'tablet' && pairingId) {
      await recordPairedDeviceBestEffort(sb, staff.venue_id, {
        pairing_id: pairingId,
        device_id: `paired-${staff.venue_id}-table-${tableNumber}-v${current.version}-${pairingId}-${issuedAt}`,
        table_number: tableNumber,
        kind,
        issued_at: new Date(issuedAt).toISOString(),
        expires_at: expiresAtIso,
        status: 'active',
      }, staff.linked_user_id || staff.user_id || null);
    }

    await audit('device_credential_issued', staff, { kind, table_number: tableNumber, device_id: pairingId }, req);

    return res.status(200).json({
      success: true,
      data: {
        token,
        pairing_id: pairingId,
        kind,
        venue_id: staff.venue_id,
        table_number: tableNumber,
        expires_at: expiresAtIso,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
