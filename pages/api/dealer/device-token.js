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
  DEVICE_KINDS,
  DEVICE_CREDENTIAL_TTL_MS,
  extractPairingId,
  parseHeartbeatDeviceId,
  signDeviceCredential,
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

const MAX_PAIRED_DEVICES_TRACKED = 200;
const PING_TTL_MS = 24 * 60 * 60 * 1000;
const FLEET_PAIRING_SHEET_MAX_TABLES = 50;
const FLEET_PAIRING_SHEET_TTL_MS = 15 * 60 * 1000;
const ONLINE_HEARTBEAT_TTL_MS = 2 * 60 * 1000;
const VALID_CAMERA_PERMISSIONS = new Set(['granted', 'denied', 'prompt', 'unknown']);
const VALID_SYNC_MODES = new Set(['live', 'polling', 'offline']);
const VALID_POWER_MODES = new Set(['dim', 'wake']);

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
      return { ok: false, error: 'Camera Permission Must Be Granted, Denied, Prompt, Or Unknown' };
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

  return {
    ok: true,
    telemetry: {
      battery_pct: batteryPct,
      battery_charging: batteryCharging,
      wake_lock: wakeLock,
      camera_permission: cameraPermission,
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

  return {
    battery_pct: batteryPct,
    battery_charging: batteryCharging,
    wake_lock: wakeLock,
    camera_permission: cameraPermission,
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
    await logAction(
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

function entryMatchesTarget(entry, key, { tableNumber = null, pairingId = null, rawDeviceId = null }) {
  if (tableNumber !== null) {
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
    const current = await readDeviceRevocationState(supabase, venueId);
    if (current.error) return;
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
    if (saved.error) {
      console.warn('[dealer/device-token] paired_devices record warning:', saved.error?.message || saved.error);
    }
  } catch (err) {
    console.warn('[dealer/device-token] paired_devices record warning:', err?.message || err);
  }
}

/**
 * Best-effort removal of revoked tablet heartbeat row(s) from commander_table_displays
 * so Fleet Status, Needs Attention, and Closeout Checklist update immediately.
 */
async function cleanupDisplayRows(supabase, venueId, { tableNumber = null, pairingId = null }) {
  try {
    if (!pairingId && tableNumber === null) return;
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
        const devId = String(row?.device_id || '');
        if (!devId) return false;
        if (pairingId) {
          const parsedPid = extractPairingId(devId);
          return parsedPid === pairingId || devId === pairingId;
        }
        const parsed = parseHeartbeatDeviceId(devId);
        return parsed !== null && Number(parsed.table_number) === Number(tableNumber);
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

async function recordPairedDevicesBatchBestEffort(supabase, venueId, records, updatedBy) {
  if (!Array.isArray(records) || records.length === 0) return;
  try {
    const current = await readDeviceRevocationState(supabase, venueId);
    if (current.error) return;
    const tc = current.row?.desk_customization?.tc_config;
    const existing = Array.isArray(tc?.paired_devices) ? tc.paired_devices : [];
    const newIds = new Set(records.map((r) => r.pairing_id));
    const next = [
      ...records,
      ...existing.filter((d) => d && !newIds.has(d.pairing_id)),
    ].slice(0, MAX_PAIRED_DEVICES_TRACKED);
    const saved = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: current.row,
      path: ['tc_config', 'paired_devices'],
      value: next,
      updatedBy,
    });
    if (saved.error) {
      console.warn('[dealer/device-token] paired_devices batch record warning:', saved.error?.message || saved.error);
    }
  } catch (err) {
    console.warn('[dealer/device-token] paired_devices batch record warning:', err?.message || err);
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

  const [revocationState, displaysRes] = await Promise.all([
    readDeviceRevocationState(sb, venueId, now),
    sb
      .from('commander_table_displays')
      .select('device_id, device_name, device_type, is_online, last_heartbeat, config')
      .eq('venue_id', venueId)
      .eq('device_type', 'tablet')
      .order('last_heartbeat', { ascending: false })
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
  const mergedConfig = telemetry
    ? {
        ...baseConfig,
        telemetry,
        ...(telemetry.battery_pct !== null ? { battery_pct: telemetry.battery_pct, battery_level: telemetry.battery_pct } : {}),
        ...(telemetry.battery_charging !== null ? { battery_charging: telemetry.battery_charging, is_charging: telemetry.battery_charging } : {}),
        battery_reported_at: nowIso,
        wake_lock: telemetry.wake_lock,
        camera_permission: telemetry.camera_permission,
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
  const pairedRecordsToSave = [];

  for (const tableNum of targetNumbers) {
    const tableRow = tableByNumber.get(tableNum);
    const tableCutoff = Number(current.revoked_table_versions[String(tableNum)]) || 0;
    const issuedAt = Math.max(nowMs, tableCutoff + 1);
    let token;
    try {
      token = signDeviceCredential({
        kind: 'tablet',
        venue_id: staff.venue_id,
        table_number: tableNum,
        version: current.version,
        issued_at: issuedAt,
      });
    } catch (signErr) {
      console.warn('[dealer/device-token] fleet sheet signing failed:', signErr?.message || signErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Issue Fleet Pairing Sheet' },
      });
    }
    const parsed = parseDeviceCredential(token, issuedAt);
    const pairingId = parsed.credential?.pairing_id || null;
    const credentialExpiresAtIso = new Date(issuedAt + DEVICE_CREDENTIAL_TTL_MS).toISOString();
    const qrUrl = `/commander/tablet/${tableNum}?venue=${encodeURIComponent(String(staff.venue_id))}&pair=${encodeURIComponent(token)}`;

    items.push({
      table_number: tableNum,
      table_name: tableRow?.table_name || `Table ${tableNum}`,
      pairing_code: token,
      token,
      pairing_id: pairingId,
      pairing_label: pairingId ? pairingId.slice(-8).toUpperCase() : null,
      qr_url: qrUrl,
      expires_at: sheetExpiresAtIso,
      credential_expires_at: credentialExpiresAtIso,
    });

    if (pairingId) {
      pairedRecordsToSave.push({
        pairing_id: pairingId,
        device_id: `paired-${staff.venue_id}-table-${tableNum}-v${current.version}-${pairingId}-${issuedAt}`,
        table_number: tableNum,
        kind: 'tablet',
        issued_at: new Date(issuedAt).toISOString(),
        expires_at: credentialExpiresAtIso,
        status: 'active',
      });
    }
  }

  await recordPairedDevicesBatchBestEffort(
    sb,
    staff.venue_id,
    pairedRecordsToSave,
    staff.linked_user_id || staff.user_id || null
  );

  await audit('fleet_pairing_sheet_issued', staff, {
    table_numbers: targetNumbers,
    count: items.length,
    expires_at: sheetExpiresAtIso,
  }, req);

  return res.status(200).json({
    success: true,
    data: {
      venue_id: staff.venue_id,
      expires_at: sheetExpiresAtIso,
      items,
    },
  });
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
  if (body.table_numbers !== undefined && body.table_numbers !== null) {
    if (!Array.isArray(body.table_numbers)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Table Numbers Must Be A List' },
      });
    }
    if (body.table_numbers.length > 0) {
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
      if (parsed.length > FLEET_PAIRING_SHEET_MAX_TABLES) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: `At Most ${FLEET_PAIRING_SHEET_MAX_TABLES} Tables Allowed` },
        });
      }
      tableNumbers = parsed.sort((a, b) => a - b);
    }
  }

  const nowIso = new Date().toISOString();
  const updatedBy = staff.linked_user_id || staff.user_id || null;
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
    console.warn('[dealer/device-token] fleet_power_mode save warning:', saved.error?.message || saved.error);
  }

  let count = tableNumbers ? tableNumbers.length : 0;
  if (!tableNumbers) {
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

  broadcastTableSync({
    venueId: staff.venue_id,
    tableNumber: tableNumbers && tableNumbers.length === 1 ? tableNumbers[0] : null,
    reason: `fleet_power_mode:${mode}`,
    event_type: 'fleet_power_mode',
    mode,
    table_numbers: tableNumbers,
  });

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
  const rawDeviceId = body.device_id ?? query.device_id ?? null;
  const rawTableNumber = body.table_number ?? query.table_number ?? null;
  const updatedBy = manager.linked_user_id || manager.user_id || null;
  const sb = getSupabase();

  // 1. Single-tablet revocation by pairing ID / display device_id
  if (rawDeviceId !== null && rawDeviceId !== undefined && String(rawDeviceId).trim() !== '') {
    const pairingId = extractPairingId(String(rawDeviceId));
    if (!pairingId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Device ID Is Required' },
      });
    }
    const hb = parseHeartbeatDeviceId(String(rawDeviceId));
    const optionalTable = parseTableNumber(rawTableNumber);
    const resolvedTable = Number.isInteger(optionalTable) ? optionalTable : (hb?.table_number ?? null);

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
  if (rawTableNumber !== null && rawTableNumber !== undefined && String(rawTableNumber).trim() !== '') {
    const tableNum = parseTableNumber(rawTableNumber);
    if (!Number.isInteger(tableNum)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required' },
      });
    }
    const revoked = await revokeTableDeviceCredentials(sb, manager.venue_id, tableNum, { updatedBy });
    if (revoked.error) {
      console.warn('[dealer/device-token] table revoke failed:', revoked.error?.message || revoked.error);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Could Not Revoke Table Tablets - Nothing Was Changed, Try Again' },
      });
    }
    await syncRevokedRegistries(sb, manager.venue_id, { tableNumber: tableNum }, updatedBy);
    await cleanupDisplayRows(sb, manager.venue_id, { tableNumber: tableNum });
    broadcastTableSync({
      venueId: manager.venue_id,
      tableNumber: tableNum,
      reason: 'device_revoked',
      event_type: 'device_revoked',
      device_id: null,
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

  // 3. Room-wide revocation (unchanged behavior)
  const raised = await raiseDeviceCredentialVersion(sb, manager.venue_id);
  if (raised.error) {
    console.warn('[dealer/device-token] unpair failed:', raised.error?.message || raised.error);
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Could Not Unpair Devices - Nothing Was Changed, Try Again' },
    });
  }
  broadcastTableSync({
    venueId: manager.venue_id,
    tableNumber: null,
    reason: 'device_revoked',
    event_type: 'device_revoked',
    device_id: null,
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

  const updatedBy = staff.linked_user_id || staff.user_id || null;
  const sb = getSupabase();

  if (action === 'ping') {
    const tableNum = parseTableNumber(body.table_number);
    if (!Number.isInteger(tableNum)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required To Ping A Tablet' },
      });
    }
    const pairingId = body.device_id ? extractPairingId(String(body.device_id)) : null;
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
    const rawDeviceId = body.device_id ? String(body.device_id).trim() : '';
    const pairingId = rawDeviceId ? extractPairingId(rawDeviceId) : null;
    if (rawDeviceId && !pairingId) {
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
    if (!pairingId && fromTable === toTable) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Source And Destination Tables Must Differ' },
      });
    }

    // Reassigning revokes the prior tablet/table pairing and mints a replacement credential,
    // so enforce the venue's `revoke_tablets` floor permission and verify the destination table exists.
    if (!(await enforceVenueFloorPermission(sb, res, staff, 'revoke_tablets', 'Reassigning Table Tablets'))) return;

    const { data: destTableRow, error: destTableErr } = await sb
      .from('commander_tables')
      .select('id, table_number')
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

    // 1. Revoke the old pairing first (fail closed before minting replacement)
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
      await syncRevokedRegistries(sb, staff.venue_id, { tableNumber: fromTable }, updatedBy);
      await cleanupDisplayRows(sb, staff.venue_id, { tableNumber: fromTable });
    }

    // 2. Read fresh revocation state & mint clean token for to_table strictly after any cutoff
    const current = await readDeviceRevocationState(sb, staff.venue_id);
    if (current.error) {
      return res.status(503).json({
        success: false,
        error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Issue Replacement Tablet Token - Try Again' },
      });
    }
    const destCutoff = Number(current.revoked_table_versions[String(toTable)]) || 0;
    const issuedAt = Math.max(Date.now(), destCutoff + 1);
    let token;
    try {
      token = signDeviceCredential({
        kind: 'tablet',
        venue_id: staff.venue_id,
        table_number: toTable,
        version: current.version,
        issued_at: issuedAt,
      });
    } catch (signErr) {
      console.warn('[dealer/device-token] reassign signing failed:', signErr?.message || signErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Pair Replacement Tablet' },
      });
    }
    const parsedNew = parseDeviceCredential(token, issuedAt);
    const newPairingId = parsedNew.credential?.pairing_id || null;
    const expiresAtIso = new Date(issuedAt + DEVICE_CREDENTIAL_TTL_MS).toISOString();

    if (newPairingId) {
      await recordPairedDeviceBestEffort(sb, staff.venue_id, {
        pairing_id: newPairingId,
        device_id: `paired-${staff.venue_id}-table-${toTable}-v${current.version}-${newPairingId}-${issuedAt}`,
        table_number: toTable,
        kind: 'tablet',
        issued_at: new Date(issuedAt).toISOString(),
        expires_at: expiresAtIso,
        status: 'active',
      }, updatedBy);
    }

    const parsedOldHb = rawDeviceId ? parseHeartbeatDeviceId(rawDeviceId) : null;
    const revokeTargetTable = fromTable !== null ? fromTable : (parsedOldHb?.table_number ?? null);
    broadcastTableSync({
      venueId: staff.venue_id,
      tableNumber: revokeTargetTable,
      reason: 'device_revoked',
      event_type: 'device_revoked',
      device_id: revokedDeviceId || null,
    });

    await audit('reassign_table_tablet', staff, {
      device_id: revokedDeviceId || newPairingId,
      revoked_device_id: revokedDeviceId,
      new_pairing_id: newPairingId,
      from_table: fromTable,
      to_table: toTable,
      table_number: toTable,
    }, req);

    return res.status(200).json({
      success: true,
      data: {
        action: 'reassign',
        revoked_device_id: revokedDeviceId,
        from_table: fromTable,
        to_table: toTable,
        table_number: toTable,
        venue_id: staff.venue_id,
        token,
        pairing_id: newPairingId,
        expires_at: expiresAtIso,
      },
    });
  }

  return res.status(400).json({
    success: false,
    error: { code: 'VALIDATION_ERROR', message: 'Action Must Be Ping Or Reassign' },
  });
}

// Auth: STAFF (GET/POST), DEVICE (heartbeat), SUPERVISOR (PATCH/fleet ops), MANAGER (DELETE). The room is the session's room.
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
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    if (req.method === 'GET') return await handleGet(req, res);
    if (req.method === 'DELETE') return await handleDelete(req, res);
    if (req.method === 'PATCH') return await handlePatch(req, res);

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const postAction = String(body.action || '').trim().toLowerCase();
    if (postAction === 'heartbeat') return await handleHeartbeat(req, res);
    if (postAction === 'fleet_pairing_sheet') return await handleFleetPairingSheet(req, res);
    if (postAction === 'fleet_power_mode') return await handleFleetPowerMode(req, res);

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const kind = typeof body.kind === 'string' && body.kind ? body.kind.trim().toLowerCase() : 'tablet';
    if (!DEVICE_KINDS.includes(kind)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Device Kind Must Be Tablet Or Kiosk' },
      });
    }
    let tableNumber = null;
    if (kind === 'tablet') {
      tableNumber = Number(body.table_number);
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
