/**
 * POST /api/internal/tournament-alerts
 *
 * Sends due player tournament reminders (2026-12-14, Phase 6). Rules in
 * src/lib/commander/tournamentAlerts.js. Only caller: the World Hub's Open Claw
 * dispatcher every 5 minutes, through pages/api/internal/commander-tournament-alerts.js
 * on the hub, with `X-Relay-Ticket` signed by SUPABASE_JWT_SECRET for the purpose
 * `commander-tournament-alerts` over the body's (empty) `payload` - the same
 * shape as tournament-watch.js. Each run is recorded in cron_execution_log as
 * /commander/internal/tournament-alerts. 500 only when the event or entry reads
 * fail; a single message that could not be delivered is counted, not fatal.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyRelayTicket } from '../../../src/lib/relay/relayTicket.js';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { runTournamentAlerts, RELAY_PURPOSE_TOURNAMENT_ALERTS } from '../../../src/lib/commander/tournamentAlerts';
import { sendPushNotification } from '../../../src/lib/commander/pushNotifications';
import { sendSMS } from '../../../src/lib/commander/twilio';
import { sendCommanderEmail } from '../../../src/lib/commander/emailSender';

export const config = { maxDuration: 30 };
export const CRON_JOB_NAME = '/commander/internal/tournament-alerts';

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function recordRun(sb, { startedAt, ok, result, error }) {
  try {
    if (!sb) return;
    const { error: dbErr } = await sb.from('cron_execution_log').insert({
      job_name: CRON_JOB_NAME,
      status: ok ? 'success' : 'error',
      started_at: new Date(startedAt).toISOString(),
      completed_at: new Date().toISOString(),
      duration_ms: Date.now() - startedAt,
      result: result || null,
      error: error || null,
    });
    if (dbErr) console.warn('[tournament-alerts] run record failed:', dbErr.message);
  } catch (err) {
    console.warn('[tournament-alerts] run record failed:', err?.message || err);
  }
}

export const SENDERS = Object.freeze({
  push: (opts) => sendPushNotification(opts),
  sms: (phone, body) => sendSMS(phone, body),
  email: (msg) => sendCommanderEmail(msg),
});

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }
  const startedAt = Date.now();
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) return res.status(503).json({ ok: false, error: 'Relay Secret Not Configured' });
  const payload = typeof req.body?.payload === 'string' ? req.body.payload : '';
  const ticket = verifyRelayTicket(req.headers['x-relay-ticket'], secret, RELAY_PURPOSE_TOURNAMENT_ALERTS, payload);
  if (!ticket.ok) return res.status(401).json({ ok: false, error: 'Unauthorized' });

  const sb = admin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Database Not Configured' });
  try {
    const summary = await runTournamentAlerts(sb, { senders: SENDERS });
    await recordRun(sb, { startedAt, ok: summary.ok, result: summary, error: summary.error || null });
    const body = { ...summary };
    return res.status(summary.ok ? 200 : 500).json(body);
  } catch (err) {
    console.warn('[tournament-alerts] run failed:', err?.message || err);
    await recordRun(sb, { startedAt, ok: false, error: String(err?.message || err).slice(0, 300) });
    return res.status(500).json({ ok: false, error: 'Tournament Alerts Failed' });
  }
}
