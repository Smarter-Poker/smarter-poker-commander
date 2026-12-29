/**
 * Unified Floor Hardware Fleet Watchdog API (Phase 5 - P5-17)
 * POST /api/system/hardware-fleet - Upsert tablet / Star CloudPRNT / scanner telemetry
 * GET  /api/system/hardware-fleet - Venue hardware fleet health summary + active alerts
 *
 * Automatically raises `alert_active = true` when:
 *  - `battery_pct < 15 && !is_charging`
 *  - OR `printer_status IN ('paper_low', 'paper_out', 'cover_open', 'jammed', 'offline')`
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

export const PRINTER_ALERT_STATUSES = Object.freeze([
  'paper_low',
  'paper_out',
  'cover_open',
  'jammed',
  'offline',
]);

export const LOW_BATTERY_THRESHOLD_PCT = 15;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('system/hardware-fleet');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Pure watchdog alert evaluator for a hardware telemetry heartbeat.
 */
export function evaluateHardwareAlert({
  battery_pct = null,
  is_charging = false,
  printer_status = 'ready',
} = {}) {
  const reasons = [];
  const hasBattery = battery_pct !== null && battery_pct !== undefined && battery_pct !== '' && Number.isFinite(Number(battery_pct));
  const batteryVal = hasBattery ? Math.max(0, Math.min(100, Math.round(Number(battery_pct)))) : null;
  const charging = is_charging === true;

  if (batteryVal !== null && batteryVal < LOW_BATTERY_THRESHOLD_PCT && !charging) {
    reasons.push('low_battery');
  }

  const normalizedPrinter = String(printer_status || 'ready').trim().toLowerCase();
  if (PRINTER_ALERT_STATUSES.includes(normalizedPrinter)) {
    reasons.push(`printer_${normalizedPrinter}`);
  }

  return {
    battery_pct: batteryVal,
    is_charging: charging,
    printer_status: normalizedPrinter || 'ready',
    alert_active: reasons.length > 0,
    alert_reasons: reasons,
  };
}

/**
 * @param {any} req
 * @param {any} res
 */
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const rawVenueId = req.method === 'POST'
      ? (req.body?.venue_id ?? staff.venue_id)
      : (req.query?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);

    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Positive venue_id Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Hardware Fleet Watchdog')) return;

    const sb = getSupabase();

    if (req.method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const deviceKey = String(body.device_key ?? body.device_id ?? '').trim().slice(0, 128);
      if (!deviceKey) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'device_key Is Required' },
        });
      }

      const evaluation = evaluateHardwareAlert({
        battery_pct: body.battery_pct,
        is_charging: body.is_charging,
        printer_status: body.printer_status,
      });

      const row = {
        venue_id: venueId,
        device_key: deviceKey,
        label: String(body.label ?? body.device_label ?? deviceKey).trim().slice(0, 120),
        device_type: String(body.device_type ?? body.device_role ?? 'tablet').trim().slice(0, 40),
        battery_pct: evaluation.battery_pct,
        is_charging: evaluation.is_charging,
        printer_status: evaluation.printer_status,
        scanner_connected: body.scanner_connected === true,
        app_version: String(body.app_version || 'unknown').trim().slice(0, 64),
        alert_active: evaluation.alert_active,
        alert_reason: evaluation.alert_reasons.length > 0 ? evaluation.alert_reasons.join(',') : null,
        last_seen_at: new Date().toISOString(),
      };

      const { data: upserted, error: upsertErr } = await sb
        .from('commander_hardware_telemetry')
        .upsert(row, { onConflict: 'venue_id,device_key' })
        .select('*')
        .maybeSingle();

      if (upsertErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Save Hardware Telemetry' },
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          telemetry: upserted || row,
          alert_active: evaluation.alert_active,
          alert_reasons: evaluation.alert_reasons,
        },
      });
    }

    // GET: fleet health summary + active alerts
    const { data: devicesRaw, error: listErr } = await sb
      .from('commander_hardware_telemetry')
      .select('id, venue_id, device_key, label, device_type, battery_pct, is_charging, printer_status, scanner_connected, app_version, alert_active, alert_reason, last_seen_at')
      .eq('venue_id', venueId)
      .order('last_seen_at', { ascending: false })
      .limit(200);

    if (listErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Hardware Fleet Telemetry' },
      });
    }

    const devices = (Array.isArray(devicesRaw) ? devicesRaw : []).map((d) => {
      const evaluated = evaluateHardwareAlert(d);
      const parsedReasons = typeof d.alert_reason === 'string' && d.alert_reason.trim()
        ? d.alert_reason.split(',').map((/** @type {string} */ s) => s.trim()).filter(Boolean)
        : [];
      return {
        ...d,
        device_id: d.device_key,
        device_label: d.label,
        device_role: d.device_type,
        alert_active: d.alert_active === true || evaluated.alert_active,
        alert_reasons: parsedReasons.length > 0 ? parsedReasons : evaluated.alert_reasons,
      };
    });

    const activeAlerts = devices.filter((d) => d.alert_active);
    const lowBatteryCount = devices.filter(
      (d) => d.battery_pct !== null && Number(d.battery_pct) < LOW_BATTERY_THRESHOLD_PCT && !d.is_charging,
    ).length;
    const printerAlertCount = devices.filter(
      (d) => PRINTER_ALERT_STATUSES.includes(String(d.printer_status || '').toLowerCase()),
    ).length;
    const scannerOfflineCount = devices.filter((d) => d.scanner_connected === false).length;

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        summary: {
          total_devices: devices.length,
          healthy_count: devices.length - activeAlerts.length,
          alert_count: activeAlerts.length,
          low_battery_count: lowBatteryCount,
          printer_alert_count: printerAlertCount,
          scanner_offline_count: scannerOfflineCount,
        },
        active_alerts: activeAlerts,
        devices,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/system/hardware-fleet] error:', /** @type {any} */ (err)?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
