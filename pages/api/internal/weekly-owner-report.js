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
 * Body: { payload: '{"dry":true,"venue_id":123}' } - both optional. `dry`
 * computes and returns what WOULD be sent without sending or recording.
 * A room with no activity in the week, or with Owner Email Reports switched
 * off in Settings, gets nothing.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyRelayTicket, RELAY_PURPOSE_WEEKLY_REPORT } from '../../../src/lib/relay/relayTicket.js';
import { computePeriodMetrics } from '../../../src/lib/commander/periodMetrics';
import { businessDateKey, businessDayRange, venueTimeZone } from '../../../src/lib/commander/businessDate';
import {
  WEEKLY_EMAIL_ACTION, OWNER_EMAIL_SETTING, lastFullWeek, weekHasActivity, fetchOwnerEmails, buildWeeklyOwnerEmail,
} from '../../../src/lib/commander/weeklyOwnerReport';
import { sendCommanderEmail, emailConfigured } from '../../../src/lib/commander/emailSender';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';

export const config = { maxDuration: 60 };

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) return res.status(503).json({ ok: false, error: 'Relay Secret Not Configured' });
  const payload = typeof req.body?.payload === 'string' ? req.body.payload : '';
  const ticket = verifyRelayTicket(req.headers['x-relay-ticket'], secret, RELAY_PURPOSE_WEEKLY_REPORT, payload);
  if (!ticket.ok) return res.status(401).json({ ok: false, error: 'Unauthorized' });

  let opts = {};
  try { opts = payload ? JSON.parse(payload) : {}; } catch { return res.status(400).json({ ok: false, error: 'Bad Payload' }); }
  const dry = opts.dry === true;
  const onlyVenue = Number.isInteger(Number(opts.venue_id)) && opts.venue_id != null ? Number(opts.venue_id) : null;

  const sb = admin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Database Not Configured' });
  if (!dry && !emailConfigured()) return res.status(503).json({ ok: false, error: 'Email Provider Not Configured' });

  try {
    let q = sb.from('poker_venues').select('id, name, state, timezone').eq('commander_enabled', true).limit(500);
    if (onlyVenue) q = q.eq('id', onlyVenue);
    const { data: venues, error: vErr } = await q;
    if (vErr) throw vErr;

    const results = [];
    for (const venue of venues || []) {
      const row = { venue_id: venue.id, sent: 0, skipped: null };
      try {
        const tz = venueTimeZone(venue);
        const week = lastFullWeek(businessDateKey(new Date(), tz));
        row.week_start = week.start;

        const { data: settings, error: sErr } = await sb
          .from('commander_venue_settings')
          .select('desk_customization')
          .eq('venue_id', venue.id)
          .maybeSingle();
        if (sErr) throw sErr;
        const ext = settings?.desk_customization?.tc_config || {};
        if (ext[OWNER_EMAIL_SETTING] === false) { row.skipped = 'switched_off'; results.push(row); continue; }

        if (!dry) {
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

        const cur = await computePeriodMetrics(sb, venue.id, businessDayRange(week.start, tz).start, businessDayRange(week.end, tz).end);
        if (!weekHasActivity(cur)) { row.skipped = 'no_activity'; results.push(row); continue; }
        const prev = await computePeriodMetrics(sb, venue.id, businessDayRange(week.prevStart, tz).start, businessDayRange(week.prevEnd, tz).end);

        const recipients = await fetchOwnerEmails(sb, venue.id, ext.owner_report_emails);
        row.recipients = recipients.length;
        if (!recipients.length) { row.skipped = 'no_owner_email'; results.push(row); continue; }

        const email = buildWeeklyOwnerEmail({ venueName: venue.name, week, current: cur, prev });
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
            details: { week_start: week.start, week_end: week.end, sent: row.sent, revenue: cur.revenue },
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
    const failed = results.filter((r) => r.skipped === 'error' || r.skipped === 'send_failed').length;
    const body = { ok: failed === 0, rooms: results.length, sent: results.reduce((n, r) => n + r.sent, 0), results };
    return res.status(failed === 0 ? 200 : 500).json(body);
  } catch (err) {
    console.warn('[weekly-owner-report] error:', err);
    return res.status(500).json({ ok: false, error: 'Internal Server Error' });
  }
}
