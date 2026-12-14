/**
 * POST /api/internal/weekly-owner-report
 *
 * Sends each live room's owners one email about the room's last full week.
 * It has no schedule of its own: the World Hub's existing morning digest run
 * calls it on Monday (and again Tuesday as a catch-up) with a relay ticket
 * signed by SUPABASE_JWT_SECRET (src/lib/relay/relayTicket.js). Sending twice
 * is impossible: each room's week is recorded in commander_system_log and a
 * recorded week is skipped.
 *
 * A manager can also send their own room's report from Settings (staff
 * session instead of a ticket; their room only; `resend` sends a week again).
 *
 * Every ticket call - a refused one too - is recorded in cron_execution_log
 * as /commander/internal/weekly-owner-report. The first Monday run
 * (2026-12-07) failed and its only trace was a console line that had expired
 * by the time anyone looked.
 *
 * Body: { payload: '{"dry":true,"venue_id":123}' } - both optional. `dry`
 * computes and returns what WOULD be sent without sending or recording.
 * A room with no activity in the week, or with Owner Email Reports switched
 * off in Settings, gets nothing.
 *
 * The same ticket run also sends the WEEKLY scheduled reports rooms chose in
 * Settings > Notifications (src/lib/commander/scheduledReports.js), each
 * room's week recorded once in commander_system_log (2026-12-11).
 *
 * Since 2026-12-14 the email carries a "Memberships & Rewards" block (new
 * signups, renewals, lapses, expiring in the next 7 days, tier-ups, promo and
 * upgrade credit totals, rewards anomalies; src/lib/commander/rewardsEconomics.js).
 * The schedule is unchanged.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyRelayTicket, RELAY_PURPOSE_WEEKLY_REPORT } from '../../../src/lib/relay/relayTicket.js';
import { computePeriodMetrics } from '../../../src/lib/commander/periodMetrics';
import { periodInstants } from '../../../src/lib/commander/periodComparison';
import { businessDateKey, normalizeRolloverHour, venueTimeZone } from '../../../src/lib/commander/businessDate';
import {
  WEEKLY_EMAIL_ACTION, OWNER_EMAIL_SETTING, lastFullWeek, weekHasActivity, fetchOwnerEmails, buildWeeklyOwnerEmail,
  fetchAuditChainFingerprint,
} from '../../../src/lib/commander/weeklyOwnerReport';
import { sendCommanderEmail, emailConfigured } from '../../../src/lib/commander/emailSender';
import { runScheduledReports } from '../../../src/lib/commander/scheduledReports';
import { gatherMembershipDigest } from '../../../src/lib/commander/rewardsEconomicsServer';
import { detectExpiredMemberships } from '../../../src/lib/commander/memberEvents';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { guardManager } from '../../../src/lib/commander/auth';

export const config = { maxDuration: 60 };

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export const CRON_JOB_NAME = '/commander/internal/weekly-owner-report';

async function recordRun(sb, { startedAt, ok, result, error }) {
  try {
    const client = sb || admin();
    if (!client) return;
    const { error: dbErr } = await client.from('cron_execution_log').insert({
      job_name: CRON_JOB_NAME,
      status: ok ? 'success' : 'error',
      started_at: new Date(startedAt).toISOString(),
      completed_at: new Date().toISOString(),
      duration_ms: Date.now() - startedAt,
      result: result || null,
      error: error || null,
    });
    if (dbErr) console.warn('[weekly-owner-report] run record failed:', dbErr.message);
  } catch (err) {
    console.warn('[weekly-owner-report] run record failed:', err?.message || err);
  }
}

/**
 * The last full week and the week before it, as instants on the venue's
 * business days: its zone and its rollover hour
 * (desk_customization.tc_config.business_day_rollover_hour, 0..12, as
 * fetchVenueRolloverHour reads it). r3 sweep 2026-12-11: the weekly email cut
 * its weeks at midnight while the scheduled reports beside it, Close Day and
 * the Reports pages cut them at the rollover hour.
 */
export function weeklyReportWindows(venue, tcConfig, now = new Date()) {
  const tz = venueTimeZone(venue);
  const raw = tcConfig?.business_day_rollover_hour;
  const h = raw === undefined || raw === null || raw === '' ? 0 : normalizeRolloverHour(raw);
  const rolloverHour = h <= 12 ? h : 0;
  const week = lastFullWeek(businessDateKey(now, tz, rolloverHour));
  const span = (a, b) => periodInstants(a, b, tz, rolloverHour);
  return { tz, rolloverHour, week, current: span(week.start, week.end), previous: span(week.prevStart, week.prevEnd) };
}

/** Send (or, dry, describe) the last full week's email for each venue. */
async function runVenues(sb, venues, { dry, resend }) {
  const results = [];
  for (const venue of venues || []) {
    const row = { venue_id: venue.id, sent: 0, skipped: null };
    try {
      const { data: settings, error: sErr } = await sb
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', venue.id)
        .maybeSingle();
      if (sErr) throw sErr;
      const ext = settings?.desk_customization?.tc_config || {};
      const windows = weeklyReportWindows(venue, ext);
      const { week } = windows;
      row.week_start = week.start;
      if (ext[OWNER_EMAIL_SETTING] === false) { row.skipped = 'switched_off'; results.push(row); continue; }

      if (!dry && !resend) {
        const { data: already, error: aErr } = await sb
          .from('commander_system_log')
          .select('id')
          .eq('venue_id', venue.id)
          .eq('action', WEEKLY_EMAIL_ACTION)
          .contains('details', { week_start: week.start })
          .limit(1);
        if (aErr) throw aErr;
        if (already && already.length) { row.skipped = 'already_sent'; results.push(row); continue; }
      }

      const cur = await computePeriodMetrics(sb, venue.id, windows.current.start, windows.current.endInclusive);
      if (!weekHasActivity(cur)) { row.skipped = 'no_activity'; results.push(row); continue; }
      const prev = await computePeriodMetrics(sb, venue.id, windows.previous.start, windows.previous.endInclusive);

      const recipients = await fetchOwnerEmails(sb, venue.id, ext.owner_report_emails);
      row.recipients = recipients.length;
      if (!recipients.length) { row.skipped = 'no_owner_email'; results.push(row); continue; }

      // The newest nightly audit chain head, printed so owners hold a copy
      // outside the database. A failed read says Unavailable; it never stops the email.
      const fingerprint = await fetchAuditChainFingerprint(sb, venue.id);
      row.audit_fingerprint = fingerprint.status;
      // Memberships & Rewards block (Phase 5): null when its reads fail, which
      // the email shows as Unavailable; it never stops the email.
      const memberships = await gatherMembershipDigest(sb, venue.id, {
        start: windows.current.start, endInclusive: windows.current.endInclusive, timeZone: windows.tz,
      });
      row.memberships = memberships ? 'ok' : 'unavailable';
      if (!dry) {
        await detectExpiredMemberships(sb, venue.id, { sinceIso: windows.current.start, nowIso: new Date().toISOString() });
      }
      const email = buildWeeklyOwnerEmail({ venueName: venue.name, week, current: cur, prev, fingerprint, memberships });
      if (dry) { row.skipped = 'dry_run'; row.subject = email.subject; row.revenue = cur.revenue; results.push(row); continue; }

      const errors = [];
      for (const to of recipients) {
        const sent = await sendCommanderEmail({ to, subject: email.subject, html: email.html, text: email.text });
        if (sent.ok) row.sent += 1; else errors.push(sent.error);
      }
      if (row.sent > 0) {
        const { error: logErr } = await sb.from('commander_system_log').insert({
          venue_id: venue.id,
          action: WEEKLY_EMAIL_ACTION,
          details: {
            week_start: week.start, week_end: week.end, sent: row.sent, revenue: cur.revenue,
            audit_head_seq: fingerprint.anchor?.head_seq ?? null,
            audit_head_hash: fingerprint.anchor?.head_hash ?? null,
            audit_anchor_date: fingerprint.anchor?.anchor_date ?? null,
          },
          performed_by_name: 'weekly owner email',
        });
        if (logErr) console.warn('[weekly-owner-report] log insert failed:', logErr.message);
      } else {
        row.skipped = 'send_failed';
        row.error = String(errors[0] || 'unknown').slice(0, 200);
      }
    } catch (err) {
      row.skipped = 'error';
      row.error = String(err?.message || err).slice(0, 200);
    }
    results.push(row);
  }
  return results;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }
  const startedAt = Date.now();

  // A manager sending their own room's report from Settings.
  if (req.headers['x-staff-session'] && !req.headers['x-relay-ticket']) {
    const staff = await guardManager(req, res);
    if (!staff) return;
    const sb = admin();
    if (!sb) return res.status(503).json({ ok: false, error: 'Database Not Configured' });
    if (!emailConfigured()) return res.status(503).json({ ok: false, error: 'Email Provider Not Configured' });
    try {
      const { data: venues, error } = await sb.from('poker_venues').select('id, name, state, timezone').eq('id', staff.venue_id).limit(1);
      if (error) throw error;
      const [row] = await runVenues(sb, venues || [], { dry: false, resend: req.body?.resend === true });
      const ok = row && row.sent > 0;
      const reason = {
        already_sent: "Last Week's Report Was Already Sent",
        no_activity: 'Nothing Happened In The Room Last Week, So There Is Nothing To Report',
        no_owner_email: 'No Owner Email On File. Add One Under Owner Email Reports',
        switched_off: 'Owner Email Reports Are Switched Off',
      }[row?.skipped] || row?.error || 'The Report Could Not Be Sent';
      const body = ok ? { ok: true, sent: row.sent, week_start: row.week_start } : { ok: false, error: reason, skipped: row?.skipped || null };
      return res.status(200).json(body);
    } catch (err) {
      console.warn('[weekly-owner-report] manager send failed:', err);
      return res.status(500).json({ ok: false, error: 'Internal Server Error' });
    }
  }

  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) {
    await recordRun(null, { startedAt, ok: false, error: 'relay secret not configured' });
    return res.status(503).json({ ok: false, error: 'Relay Secret Not Configured' });
  }
  const payload = typeof req.body?.payload === 'string' ? req.body.payload : '';
  const ticket = verifyRelayTicket(req.headers['x-relay-ticket'], secret, RELAY_PURPOSE_WEEKLY_REPORT, payload);
  if (!ticket.ok) {
    // Only a call that carried a ticket is recorded: an empty probe of the URL is not a run.
    if (req.headers['x-relay-ticket']) await recordRun(null, { startedAt, ok: false, error: `ticket refused: ${ticket.reason}` });
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  let opts = {};
  try { opts = payload ? JSON.parse(payload) : {}; } catch { return res.status(400).json({ ok: false, error: 'Bad Payload' }); }
  const dry = opts.dry === true;
  const onlyVenue = Number.isInteger(Number(opts.venue_id)) && opts.venue_id != null ? Number(opts.venue_id) : null;

  const sb = admin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Database Not Configured' });
  if (!dry && !emailConfigured()) {
    await recordRun(sb, { startedAt, ok: false, error: 'email provider not configured' });
    return res.status(503).json({ ok: false, error: 'Email Provider Not Configured' });
  }

  try {
    let q = sb.from('poker_venues').select('id, name, state, timezone').eq('commander_enabled', true).limit(500);
    if (onlyVenue) q = q.eq('id', onlyVenue);
    const { data: venues, error: vErr } = await q;
    if (vErr) throw vErr;
    const results = await runVenues(sb, venues || [], { dry, resend: false });
    // The weekly scheduled reports a room chose in Settings ride the same
    // Monday run (src/lib/commander/scheduledReports.js); rooms that chose
    // none, or daily, are skipped without sending.
    const scheduled = [];
    for (const venue of venues || []) {
      const r = await runScheduledReports(sb, venue.id, { cadence: 'weekly', dry, venue });
      if (r.skipped !== 'not_scheduled' && r.skipped !== 'switched_off') scheduled.push(r);
    }
    const isFailure = (r) => r.skipped === 'error' || r.skipped === 'send_failed';
    const failed = results.filter(isFailure).length + scheduled.filter(isFailure).length;
    const body = {
      ok: failed === 0,
      rooms: results.length,
      sent: results.reduce((n, r) => n + r.sent, 0),
      results,
      scheduled_sent: scheduled.reduce((n, r) => n + r.sent, 0),
      scheduled,
    };
    if (!dry) {
      await recordRun(sb, {
        startedAt,
        ok: failed === 0,
        result: {
          rooms: body.rooms,
          sent: body.sent,
          results: results.map((r) => ({ venue_id: r.venue_id, sent: r.sent, skipped: r.skipped || null, error: r.error || null })),
          scheduled: scheduled.map((r) => ({ venue_id: r.venue_id, sent: r.sent, skipped: r.skipped || null, error: r.error || null })),
        },
        error: failed ? [...results, ...scheduled].find((r) => r.error)?.error || 'send failed' : null,
      });
    }
    return res.status(failed === 0 ? 200 : 500).json(body);
  } catch (err) {
    console.warn('[weekly-owner-report] error:', err);
    await recordRun(sb, { startedAt, ok: false, error: String(err?.message || err).slice(0, 300) });
    return res.status(500).json({ ok: false, error: 'Internal Server Error' });
  }
}
