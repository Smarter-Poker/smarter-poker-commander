// @ts-check
/**
 * Station Check API (2026-12-18)
 * GET  /api/commander/cashier/station-check?venue_id=X   the newest check of each station
 * POST /api/commander/cashier/station-check { venue_id, station, device, results }
 *
 * Kept in commander_activity_log, the room's existing health record. Holds
 * which step worked, never a PIN, a card number or a player.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_ROLES, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { STATION_CHECK_EVENT, failedSteps, latestByStation, readStationCheck } from '../../../src/lib/commander/stationCheck';
import { logAudit } from '../../../src/lib/commander/audit';

const KEEP_DAYS = 90;
const LAN_BRIDGE_DEFAULT_URL = 'http://127.0.0.1:18100';
const LAN_BRIDGE_DOWNLOAD_PATH = '/downloads/commander-lan-print-bridge.mjs';

function sanitizeLanBridgeTelemetry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return {
    available: Boolean(raw.available),
    paired: Boolean(raw.paired),
    printer_ip: typeof raw.printer_ip === 'string' ? raw.printer_ip.trim().slice(0, 45) : '',
    drawer_kick_ok: typeof raw.drawer_kick_ok === 'boolean' ? raw.drawer_kick_ok : null,
    burn_in_15m_passed: typeof raw.burn_in_15m_passed === 'boolean' ? raw.burn_in_15m_passed : null,
  };
}

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('cashier/station-check'));
  }
  return _supabase;
}
const refuse = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });

// Auth: STAFF - a verified staff session in its own venue; cage roles save a check.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return undefined;
    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    const venueId = Number((req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id);
    if (!Number.isInteger(venueId)) return refuse(res, 400, 'VALIDATION_ERROR', 'Venue ID Required');
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Station Check')) return undefined;
    const db = getSupabase();
    if (req.method === 'GET') {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Station Check')) return undefined;
      const since = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString();
      const { data, error } = await db.from('commander_activity_log').select('metadata, actor_name, created_at')
        .eq('venue_id', venueId).eq('event_type', STATION_CHECK_EVENT).gte('created_at', since)
        .order('created_at', { ascending: false }).limit(200);
      if (error) throw error;
      let pairingConfigured = false;
      try {
        const { data: settingsRow, error: setErr } = await db
          .from('commander_venue_settings')
          .select('lan_print_bridge_secret_hash')
          .eq('venue_id', venueId)
          .maybeSingle();
        if (!setErr && settingsRow?.lan_print_bridge_secret_hash) {
          pairingConfigured = true;
        }
      } catch {
        // Non-fatal fallback for isolated unit mocks
      }
      return res.status(200).json({
        success: true,
        data: {
          stations: latestByStation(data),
          lan_print_bridge: {
            pairing_configured: pairingConfigured,
            daemon_url: LAN_BRIDGE_DEFAULT_URL,
            download_path: LAN_BRIDGE_DOWNLOAD_PATH,
          },
          burn_in_protocol: {
            required_minutes: 15,
            steps: ['lan_tcp_9100_receipt', 'rj11_cash_drawer_kick', 'member_card_qr_scan', 'fast_pin_entry'],
          },
        },
      });
    }
    if (req.method !== 'POST') return refuse(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
    if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Station Check')) return undefined;
    const { check, error: invalid } = readStationCheck(req.body);
    if (invalid || !check) return refuse(res, 400, 'VALIDATION_ERROR', invalid || 'Invalid Station Check');
    const failed = failedSteps(check.results);
    const lanBridgeTelemetry = sanitizeLanBridgeTelemetry(req.body?.lan_bridge);
    const metadataPayload = lanBridgeTelemetry ? { ...check, lan_bridge: lanBridgeTelemetry } : check;
    const { error } = await db.from('commander_activity_log').insert({
      venue_id: venueId, event_type: STATION_CHECK_EVENT,
      message: `Station Check: ${check.station}, ${failed.length ? `${failed.length} To Fix` : 'Everything Works'}`,
      detail: failed.join('. ') || check.device,
      actor_id: staff.id || null, actor_name: staff.display_name || 'Staff', metadata: metadataPayload,
    });
    if (error) throw error;
    await logAudit({
      venueId,
      staffId: staff.id || null,
      userId: staff.user_id || staff.linked_user_id || null,
      actorType: 'staff',
      action: 'record_cage_station_check',
      actionCategory: 'admin',
      targetType: 'commander_activity_log',
      targetId: String(check.station),
      targetName: check.station,
      changes: {
        device: check.device,
        failed_steps: failed,
      },
      req,
    });
    return res.status(201).json({
      success: true,
      data: {
        station: check.station,
        failed,
        ...(lanBridgeTelemetry ? { lan_bridge: lanBridgeTelemetry } : {}),
      },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch { /* the answer below still goes out */ }
    console.error('[cashier/station-check]', err?.message || err);
    if (!res.headersSent) return refuse(res, 500, 'SERVER_ERROR', 'The Station Check Was Not Saved. Try Again');
    return undefined;
  }
}
