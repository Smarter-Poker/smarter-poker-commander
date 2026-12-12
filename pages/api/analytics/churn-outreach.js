/**
 * Closed-Loop Churn Win-Back Outreach & 14-Day Return Attribution API
 * GET  /api/commander/analytics/churn-outreach?venue_id=X&window_days=14&days=90
 * POST /api/commander/analytics/churn-outreach
 *
 * Self-contained internal outreach tracking & return-attribution engine (zero external credentials).
 * Persists tracked win-back outreach into `commander_notification_log` (`notification_type = 'churn_winback'`)
 * and matches each offer against subsequent `commander_checkins` and `commander_table_sessions`
 * within the attribution window (default 14 days).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { addDaysToKey, businessDateKey, businessDayRange } from '../../../src/lib/commander/businessDate';
import {
  computeReturnAttribution,
  validateWinBackOutreachPayload,
} from '../../../src/lib/commander/churnOutreach';

const ROW_CAP = 50000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('analytics/churn-outreach');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardManager(req, res);
    if (!staff) return;

    const rawVenueId = req.method === 'GET'
      ? (req.query?.venue_id ?? staff.venue_id)
      : (req.body?.venue_id ?? req.query?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Churn Outreach')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const windowDays = Math.min(90, Math.max(1, parseInt(String(req.query?.window_days || '14'), 10) || 14));
      const lookbackDays = Math.min(365, Math.max(7, parseInt(String(req.query?.days || '90'), 10) || 90));

      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
      const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
      const startKey = addDaysToKey(todayKey, -(lookbackDays - 1));
      const startRange = businessDayRange(startKey, timeZone, rolloverHour);
      const lookbackIso = startRange?.start || new Date(Date.now() - lookbackDays * 86400000).toISOString();

      const [logsRead, checkinsRead, sessionsRead] = await Promise.all([
        readAllPages(
          () => supabase
            .from('commander_notification_log')
            .select('id, user_id, notification_type, channel, title, body, status, sent_at, created_at, metadata')
            .eq('notification_type', 'churn_winback')
            .gte('sent_at', lookbackIso),
          { maxRows: ROW_CAP }
        ),
        readAllPages(
          () => supabase
            .from('commander_checkins')
            .select('id, member_id, checked_in_at')
            .eq('venue_id', venueId)
            .gte('checked_in_at', lookbackIso),
          { maxRows: ROW_CAP }
        ),
        readAllPages(
          () => supabase
            .from('commander_table_sessions')
            .select('id, member_id, player_name, started_at, ended_at, status')
            .eq('venue_id', venueId)
            .gte('started_at', lookbackIso),
          { maxRows: ROW_CAP }
        ),
      ]);

      // Strictly isolate notification logs to the caller's authorized venue_id
      const venueLogs = (logsRead.rows || []).filter(
        (row) => row && row.metadata && String(row.metadata.venue_id) === String(venueId)
      );

      const attribution = computeReturnAttribution(
        venueLogs,
        checkinsRead.rows || [],
        sessionsRead.rows || [],
        windowDays
      );

      return res.status(200).json({
        success: true,
        data: {
          generated_at: new Date().toISOString(),
          venue_id: venueId,
          timezone: timeZone,
          rollover_hour: rolloverHour,
          lookback_days: lookbackDays,
          ...attribution,
        },
      });
    }

    // POST: Record a tracked churn win-back offer/message in commander_notification_log
    const check = validateWinBackOutreachPayload(req.body);
    if (!check.ok) {
      return res.status(400).json({ success: false, error: check.error });
    }

    const v = check.value;
    const nowIso = new Date().toISOString();
    const userId = UUID_RE.test(v.player_id) ? v.player_id : null;
    const issuedBy = String(staff.display_name || staff.name || staff.role || 'Manager').trim();

    const insertRow = {
      user_id: userId,
      notification_type: 'churn_winback',
      channel: v.channel,
      title: v.offer_title,
      body: v.message,
      status: 'sent',
      sent_at: nowIso,
      created_at: nowIso,
      metadata: {
        venue_id: venueId,
        player_id: v.player_id,
        member_id: v.member_id,
        player_name: v.player_name,
        offer_code: v.offer_code,
        offer_title: v.offer_title,
        issued_by: issuedBy,
        issued_by_staff_id: staff.id || null,
      },
    };

    const { data: inserted, error: insertErr } = await supabase
      .from('commander_notification_log')
      .insert(insertRow)
      .select('id, user_id, notification_type, channel, title, body, status, sent_at, created_at, metadata')
      .maybeSingle();

    if (insertErr) {
      console.warn('[analytics/churn-outreach] Insert failed:', insertErr.message);
      return res.status(500).json({ success: false, error: 'Failed To Record Win-Back Outreach' });
    }

    return res.status(201).json({
      success: true,
      data: {
        outreach: inserted || { ...insertRow, id: null, created_at: nowIso },
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[analytics/churn-outreach] Error report failed:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] analytics/churn-outreach:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
