/**
 * 1-Click "New Room Launch Readiness" Pre-Flight API (Phase 7 - P7-14)
 * GET /api/system/launch-readiness?venue_id=
 *
 * Enforces guardStaff, denyUnlessRole(['owner', 'manager', 'floor']),
 * denyCrossVenue, applyRateLimit, and Cache-Control: private, no-store.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isTwilioConfigured } from '../../../src/lib/commander/twilio';
import { evaluateRoomLaunchReadiness } from '../../../src/lib/commander/roomLaunchReadiness';

const ALLOWED_ROLES = ['owner', 'manager', 'floor'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('system/launch-readiness');
    _supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return _supabase;
}

async function safeQuery(promise) {
  try {
    const res = await promise;
    return res || { data: null, count: 0, error: null };
  } catch {
    return { data: null, count: 0, error: null };
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, ALLOWED_ROLES, 'Room Launch Readiness')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Positive venue_id Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Room Launch Readiness')) return;

    const sb = getSupabase();

    const [
      venueRes,
      settingsRes,
      pinStaffRes,
      tablesRes,
      gamesRes,
      vaultRes,
      hardwareRes,
      displaysRes,
      subsRes,
    ] = await Promise.all([
      safeQuery(
        sb.from('poker_venues')
          .select('id, name, timezone, city, state, address')
          .eq('id', venueId)
          .maybeSingle(),
      ),
      safeQuery(
        sb.from('commander_venue_settings')
          .select('venue_id, sms_notifications_enabled, desk_customization')
          .eq('venue_id', venueId)
          .maybeSingle(),
      ),
      safeQuery(
        sb.from('commander_staff')
          .select('id', { count: 'exact', head: true })
          .eq('venue_id', venueId)
          .in('role', ['owner', 'manager'])
          .eq('is_active', true)
          .not('pin_code', 'is', null),
      ),
      safeQuery(
        sb.from('commander_tables')
          .select('id', { count: 'exact', head: true })
          .eq('venue_id', venueId),
      ),
      safeQuery(
        sb.from('commander_games')
          .select('id', { count: 'exact', head: true })
          .eq('venue_id', venueId),
      ),
      safeQuery(
        sb.from('commander_cash_transactions')
          .select('id', { count: 'exact', head: true })
          .eq('venue_id', venueId),
      ),
      safeQuery(
        sb.from('commander_hardware_telemetry')
          .select('printer_status')
          .eq('venue_id', venueId)
          .limit(100),
      ),
      safeQuery(
        sb.from('commander_table_displays')
          .select('id', { count: 'exact', head: true })
          .eq('venue_id', venueId),
      ),
      safeQuery(
        sb.from('commander_subscriptions')
          .select('status')
          .eq('venue_id', venueId)
          .limit(5),
      ),
    ]);

    const hardwareRows = Array.isArray(hardwareRes.data) ? hardwareRes.data : [];
    const printersOnlineCount = hardwareRows.filter(
      (d) => String(d?.printer_status || '').toLowerCase() === 'ready',
    ).length;

    const settingsRow = settingsRes.data && typeof settingsRes.data === 'object' ? settingsRes.data : {};
    const deskConfig = settingsRow.desk_customization && typeof settingsRow.desk_customization === 'object'
      ? settingsRow.desk_customization
      : {};
    const subRows = Array.isArray(subsRes.data) ? subsRes.data : [];
    const hasActiveSub = subRows.some((r) => ['active', 'trialing'].includes(String(r?.status || '').toLowerCase()));

    const snapshot = {
      venue: venueRes.data || null,
      staff_with_pin_count: Number(pinStaffRes.count) || 0,
      active_tables_count: Number(tablesRes.count) || 0,
      active_games_count: Number(gamesRes.count) || 0,
      opening_bank_cents: Number(deskConfig.opening_bank_cents) || 0,
      cage_vault_configured: (Number(vaultRes.count) || 0) > 0,
      printers_online_count: printersOnlineCount,
      displays_paired_count: Number(displaysRes.count) || 0,
      twilio_configured: isTwilioConfigured() || settingsRow.sms_notifications_enabled === true,
      email_configured: Boolean(process.env.RESEND_API_KEY) || deskConfig.email_reports_enabled === true,
      billing_active: hasActiveSub || String(deskConfig.billing_status || '').toLowerCase() === 'active',
    };

    const evaluation = evaluateRoomLaunchReadiness(snapshot);

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        checked_at: new Date().toISOString(),
        ...evaluation,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/system/launch-readiness] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
