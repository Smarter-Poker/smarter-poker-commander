// @ts-check
/**
 * POST /api/commander/reports/scheduled-email
 *
 * A manager sends their own room's scheduled owner reports now (the Send Now
 * button under Settings > Notifications > Scheduled Report Emails): the
 * reports and cadence saved in Settings, for the last closed day (daily) or
 * the last full week (weekly), to the room's owner emails. A period already
 * sent goes again. Nothing is sent while Owner Email Reports is off.
 * The scheduled sends themselves happen without this route: daily from the
 * Close Day route, weekly from the hub's Monday run of
 * /api/internal/weekly-owner-report (src/lib/commander/scheduledReports.js).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardManager } from '../../../src/lib/commander/auth';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { emailConfigured } from '../../../src/lib/commander/emailSender';
import { logAudit } from '../../../src/lib/commander/audit';
import {
  SCHEDULED_REPORTS_SETTING, latestClosedDay, normalizeScheduledReports, runScheduledReports,
} from '../../../src/lib/commander/scheduledReports';

export const config = { maxDuration: 60 };

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('reports/scheduled-email'));
  }
  return _supabase;
}

/** @type {Readonly<Record<string, string>>} */
export const SEND_NOW_REASONS = {
  switched_off: 'Owner Email Reports Are Switched Off',
  not_scheduled: 'Choose At Least One Report And Save Settings First',
  no_owner_email: 'No Owner Email On File. Add One Under Owner Email Reports',
  no_period: 'No Closed Day Yet. Close A Day First',
  email_not_configured: 'Email Provider Not Configured',
};

// Auth: MANAGER / OWNER / ADMIN (guardManager), own room only.
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardManager(req, res);
    if (!staff) return;
    const venueId = parseInt(String(staff.venue_id ?? ''), 10);
    if (!Number.isInteger(venueId)) return res.status(400).json({ success: false, error: 'Venue ID Required' });
    if (!emailConfigured()) return res.status(503).json({ success: false, error: SEND_NOW_REASONS.email_not_configured });

    const sb = getSupabase();
    const { data: settings, error: sErr } = await sb
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (sErr) throw sErr;
    const { cadence } = normalizeScheduledReports(settings?.desk_customization?.tc_config?.[SCHEDULED_REPORTS_SETTING]);
    const closedKey = cadence === 'daily' ? await latestClosedDay(sb, venueId) : undefined;

    const row = await runScheduledReports(sb, venueId, { cadence, closedKey, resend: true, settings });
    if (row.sent > 0) {
      await logAudit({
        venueId,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'send_scheduled_owner_report_now',
        actionCategory: 'export',
        targetType: 'commander_venue_settings',
        targetId: String(venueId),
        changes: {
          sent: row.sent,
          cadence,
          period_start: row.period_start || null,
        },
        req,
      });
      return res.status(200).json({ success: true, data: { sent: row.sent, cadence, period_start: row.period_start } });
    }
    const skippedKey = String(row.skipped || '');
    const status = skippedKey === 'error' || skippedKey === 'send_failed' ? 502 : 409;
    return res.status(status).json({
      success: false,
      error: SEND_NOW_REASONS[skippedKey] || 'The Reports Could Not Be Sent',
      skipped: row.skipped || null,
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/scheduled-email:', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
