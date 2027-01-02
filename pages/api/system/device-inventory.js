// @ts-check
/**
 * Active Device Inventory API (Phase 11 - P11-11)
 * GET /api/system/device-inventory?venue_id=<id>
 *
 * Queries `commander_hardware_telemetry` and `commander_table_displays` for
 * the venue and returns a unified device inventory with health summary metrics.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { withApiSloTiming } from '../../../src/lib/commander/apiSloTracker';

const ALLOWED_ROLES = ['owner', 'manager', 'floor'];
const ONLINE_WINDOW_MS = 10 * 60 * 1000;
// Same window as displays/status, so every page agrees on which TVs are online.
const DISPLAY_ONLINE_WINDOW_MS = 2 * 60 * 1000;
const LOW_BATTERY_PCT = 15;
const OFFLINE_PRINTER_STATUSES = new Set(['offline', 'paper_out', 'jammed', 'cover_open', 'error']);

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('system/device-inventory');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Unify hardware telemetry and table display rows into a single inventory view.
 *
 * @param {Array<Record<string, any>>} hardwareRows
 * @param {Array<Record<string, any>>} displayRows
 * @param {number} [nowMs]
 */
export function buildUnifiedDeviceInventory(hardwareRows = [], displayRows = [], nowMs = Date.now()) {
  const hwList = Array.isArray(hardwareRows) ? hardwareRows : [];
  const dispList = Array.isArray(displayRows) ? displayRows : [];
  const devices = [];

  for (const row of hwList) {
    if (!row || typeof row !== 'object') continue;
    const seenMs = row.last_seen_at ? new Date(row.last_seen_at).getTime() : NaN;
    const online = Number.isFinite(seenMs) && (nowMs - seenMs) <= ONLINE_WINDOW_MS;
    const batteryPct = row.battery_pct !== null && row.battery_pct !== undefined && Number.isFinite(Number(row.battery_pct))
      ? Number(row.battery_pct)
      : null;
    const printerStatus = String(row.printer_status || 'ready').trim().toLowerCase();
    const lowBattery = batteryPct !== null && batteryPct < LOW_BATTERY_PCT && row.is_charging !== true;
    const printerOffline = OFFLINE_PRINTER_STATUSES.has(printerStatus);

    devices.push({
      id: `hw:${row.id ?? row.device_key ?? ''}`,
      source: 'hardware_telemetry',
      device_key: String(row.device_key || ''),
      label: String(row.label || row.device_key || 'Hardware Device'),
      device_type: String(row.device_type || 'tablet'),
      online,
      battery_pct: batteryPct,
      is_charging: row.is_charging === true,
      low_battery: lowBattery,
      printer_status: printerStatus,
      printer_offline: printerOffline,
      alert_active: Boolean(row.alert_active || lowBattery || printerOffline),
      alert_reason: row.alert_reason ? String(row.alert_reason) : null,
      last_seen_at: row.last_seen_at ? String(row.last_seen_at) : null,
    });
  }

  for (const row of dispList) {
    if (!row || typeof row !== 'object') continue;
    const hbMs = row.last_heartbeat ? new Date(row.last_heartbeat).getTime() : NaN;
    const online = row.is_online === true && Number.isFinite(hbMs) && (nowMs - hbMs) < DISPLAY_ONLINE_WINDOW_MS;

    devices.push({
      id: `display:${row.id ?? row.device_id ?? ''}`,
      source: 'table_display',
      device_key: String(row.device_id || ''),
      label: String(row.device_name || row.device_id || 'Table Display'),
      device_type: String(row.device_type || row.display_mode || 'display'),
      online,
      battery_pct: null,
      is_charging: false,
      low_battery: false,
      printer_status: null,
      printer_offline: false,
      alert_active: !online,
      alert_reason: online ? null : 'display_offline',
      last_seen_at: row.last_heartbeat ? String(row.last_heartbeat) : null,
    });
  }

  const summary = {
    total: devices.length,
    online: devices.filter((d) => d.online).length,
    low_battery: devices.filter((d) => d.low_battery).length,
    offline_printers: devices.filter((d) => d.printer_offline).length,
  };

  return { devices, summary };
}

/**
 * @param {any} req
 * @param {any} res
 */
async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, ALLOWED_ROLES, 'Device Inventory')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Positive venue_id Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Device Inventory')) return;

    const sb = getSupabase();
    const [hardwareRes, displayRes] = await Promise.all([
      sb
        .from('commander_hardware_telemetry')
        .select('id, venue_id, device_key, device_type, label, battery_pct, is_charging, printer_status, scanner_connected, app_version, last_seen_at, alert_active, alert_reason, updated_at')
        .eq('venue_id', venueId)
        .order('updated_at', { ascending: false })
        .limit(200),
      sb
        .from('commander_table_displays')
        .select('id, venue_id, device_id, device_name, device_type, display_mode, is_online, last_heartbeat, table_id, updated_at')
        .eq('venue_id', venueId)
        .order('updated_at', { ascending: false })
        .limit(200),
    ]);

    if (hardwareRes.error && String(hardwareRes.error.code || '') !== '42P01') {
      throw hardwareRes.error;
    }
    if (displayRes.error && String(displayRes.error.code || '') !== '42P01') {
      throw displayRes.error;
    }

    const inventory = buildUnifiedDeviceInventory(
      hardwareRes.data || [],
      displayRes.data || []
    );

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        ...inventory,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

export default withApiSloTiming('system/device-inventory', handler);
