/**
 * First-Party Live Ops Telemetry API
 * GET /api/commander/admin/telemetry
 *
 * 100% first-party operational telemetry sourced directly from PostgreSQL tables
 * (`commander_audit_logs`, `poker_venues`, `commander_venue_settings`, `commander_table_displays`).
 * Zero external monitoring SDKs, zero third-party telemetry ingestion.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { resolveAdminScope } from '../../../src/lib/commander/adminAuth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const ALLOWED_ADMIN_ROLES = ['owner', 'admin'];
// Same window as displays/status, so every page agrees on which TVs are online.
const DEVICE_ONLINE_WINDOW_MS = 2 * 60 * 1000;
const TELEMETRY_WINDOW_HOURS = 24;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/telemetry');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function isDeviceOnline(device, nowMs) {
  if (!device || typeof device !== 'object') return false;
  if (device.is_online === false) return false;
  // is_online is never cleared when a TV loses power, so the heartbeat decides.
  if (device.last_heartbeat) {
    const hbMs = Date.parse(device.last_heartbeat);
    return Number.isFinite(hbMs) && nowMs - hbMs < DEVICE_ONLINE_WINDOW_MS;
  }
  return device.is_online === true;
}

function isErrorAuditLog(log) {
  if (!log || typeof log !== 'object') return false;
  const status = String(log.status || '').trim().toLowerCase();
  if (status === 'error' || status === 'failed' || status === 'failure') return true;
  return Boolean(log.error_message && String(log.error_message).trim());
}

function isSecurityAuditLog(log) {
  if (!log || typeof log !== 'object') return false;
  const cat = String(log.action_category || '').trim().toLowerCase();
  if (cat === 'security') return true;
  const action = String(log.action || '').trim().toLowerCase();
  if (cat === 'auth' && (action.includes('fail') || action.includes('denied') || action.includes('lock'))) {
    return true;
  }
  return action.includes('coalition_alert') || action.includes('security_violation') || action.includes('unauthorized');
}

/**
 * Pure helper computing fleet uptime %, recent error & security event counts,
 * active venue / open room counts, and a bounded 0..100 system health score.
 */
export function summarizeOpsTelemetry({ auditLogs = [], devices = [], venues = [] } = {}) {
  const safeLogs = Array.isArray(auditLogs) ? auditLogs : [];
  const safeDevices = Array.isArray(devices) ? devices : [];
  const safeVenues = Array.isArray(venues) ? venues : [];
  const nowMs = Date.now();

  const totalDevices = safeDevices.length;
  const onlineDevices = safeDevices.filter((d) => isDeviceOnline(d, nowMs)).length;
  const offlineDevices = Math.max(0, totalDevices - onlineDevices);
  const fleetUptimePct = totalDevices > 0
    ? Math.round((onlineDevices / totalDevices) * 1000) / 10
    : 100;

  let errorEventCount = 0;
  let securityEventCount = 0;
  for (const log of safeLogs) {
    if (isErrorAuditLog(log)) errorEventCount += 1;
    if (isSecurityAuditLog(log)) securityEventCount += 1;
  }

  const totalVenues = safeVenues.length;
  const activeVenues = safeVenues.filter((v) => v && v.is_active !== false && v.commander_enabled !== false).length;
  const openRooms = safeVenues.filter((v) => v && v.room_open === true).length;

  const uptimePenalty = Math.round((100 - fleetUptimePct) * 0.45);
  const errorPenalty = Math.min(35, errorEventCount * 5);
  const securityPenalty = Math.min(20, securityEventCount * 4);
  const systemHealthScore = Math.max(0, Math.min(100, 100 - uptimePenalty - errorPenalty - securityPenalty));

  const healthStatus = systemHealthScore >= 85
    ? 'Healthy'
    : systemHealthScore >= 60
      ? 'Degraded'
      : 'Critical';

  return {
    system_health_score: systemHealthScore,
    health_status: healthStatus,
    fleet_uptime_pct: fleetUptimePct,
    total_devices: totalDevices,
    online_devices: onlineDevices,
    offline_devices: offlineDevices,
    total_venues: totalVenues,
    active_venues: activeVenues,
    open_rooms: openRooms,
    audit_event_count: safeLogs.length,
    error_event_count: errorEventCount,
    security_event_count: securityEventCount,
    zero_external_sdk: true,
    telemetry_source: 'First-Party Postgres',
  };
}

// Auth: STAFF + ADMIN/OWNER (guardStaff + ALLOWED_ADMIN_ROLES + resolveAdminScope)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const role = String(staff.role || '').trim().toLowerCase();
    if (!ALLOWED_ADMIN_ROLES.includes(role)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Owner Or Admin Role Required' },
      });
    }

    const supabase = getSupabase();
    const scope = await resolveAdminScope(req, res, supabase, { staff });
    if (!scope.ok) {
      return res.status(scope.status || 403).json({ success: false, error: scope.error });
    }

    const { isSuperAdmin, allowedVenueIds } = scope;
    if (!isSuperAdmin && (!allowedVenueIds || allowedVenueIds.length === 0)) {
      const emptySummary = summarizeOpsTelemetry({ auditLogs: [], devices: [], venues: [] });
      return res.status(200).json({
        success: true,
        data: {
          ...emptySummary,
          window_hours: TELEMETRY_WINDOW_HOURS,
          generated_at: new Date().toISOString(),
          is_platform_admin: false,
        },
      });
    }

    const windowStartIso = new Date(Date.now() - TELEMETRY_WINDOW_HOURS * 60 * 60 * 1000).toISOString();

    let auditQuery = supabase
      .from('commander_audit_logs')
      .select('id, venue_id, action, action_category, status, error_message, created_at')
      .gte('created_at', windowStartIso)
      .order('created_at', { ascending: false })
      .limit(500);

    let venuesQuery = supabase
      .from('poker_venues')
      .select('id, name, commander_enabled, is_active, commander_tier')
      .eq('commander_enabled', true)
      .limit(500);

    let settingsQuery = supabase
      .from('commander_venue_settings')
      .select('venue_id, room_open, updated_at')
      .limit(500);

    let displaysQuery = supabase
      .from('commander_table_displays')
      .select('id, venue_id, device_name, is_online, last_heartbeat')
      .not('venue_id', 'is', null)
      .limit(500);

    if (!isSuperAdmin) {
      auditQuery = auditQuery.in('venue_id', allowedVenueIds);
      venuesQuery = venuesQuery.in('id', allowedVenueIds);
      settingsQuery = settingsQuery.in('venue_id', allowedVenueIds);
      displaysQuery = displaysQuery.in('venue_id', allowedVenueIds);
    }

    const [auditRes, venuesRes, settingsRes, displaysRes] = await Promise.all([
      auditQuery,
      venuesQuery,
      settingsQuery,
      displaysQuery,
    ]);

    if (auditRes.error) {
      console.warn('[AdminTelemetry] Audit query error:', auditRes.error.message || auditRes.error);
      return res.status(500).json({ success: false, error: 'Failed To Load Audit Telemetry' });
    }
    if (venuesRes.error) {
      console.warn('[AdminTelemetry] Venues query error:', venuesRes.error.message || venuesRes.error);
      return res.status(500).json({ success: false, error: 'Failed To Load Venue Telemetry' });
    }
    if (settingsRes.error) {
      console.warn('[AdminTelemetry] Settings query error:', settingsRes.error.message || settingsRes.error);
      return res.status(500).json({ success: false, error: 'Failed To Load Room Status Telemetry' });
    }
    if (displaysRes.error) {
      console.warn('[AdminTelemetry] Displays query error:', displaysRes.error.message || displaysRes.error);
      return res.status(500).json({ success: false, error: 'Failed To Load Fleet Telemetry' });
    }

    const roomOpenByVenue = {};
    for (const s of settingsRes.data || []) {
      roomOpenByVenue[String(s.venue_id)] = Boolean(s.room_open);
    }

    const enrichedVenues = (venuesRes.data || []).map((v) => ({
      ...v,
      room_open: Boolean(roomOpenByVenue[String(v.id)]),
    }));

    const telemetry = summarizeOpsTelemetry({
      auditLogs: auditRes.data || [],
      devices: displaysRes.data || [],
      venues: enrichedVenues,
    });

    return res.status(200).json({
      success: true,
      data: {
        ...telemetry,
        window_hours: TELEMETRY_WINDOW_HOURS,
        generated_at: new Date().toISOString(),
        is_platform_admin: isSuperAdmin,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[pages/api/admin/telemetry.js]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
