/**
 * POST /api/internal/member-messages
 *
 * Sends the automated member texts rooms switched on under Membership Plans:
 * almost next tier, tier-up congratulations and membership expiring
 * reminders. The rules are in src/lib/commander/memberMessages.js.
 *
 * One caller: the World Hub dispatcher (Open Claw) through a hub relay route,
 * with `X-Relay-Ticket` signed by SUPABASE_JWT_SECRET for the purpose
 * `commander-member-messages` over the body's `payload` string
 * (src/lib/relay/relayTicket.js), the same shape as floor-call-alerts and the
 * weekly owner report. No CRON_SECRET copy lives on this project. Each ticket
 * run is recorded in cron_execution_log as /commander/internal/member-messages.
 * Body: { payload: '{"dry":true,"venue_id":123}' }, both optional; `dry`
 * reports what is due without claiming or sending.
 *
 * No Vercel cron: the schedule lives in the World Hub Open Claw dispatcher
 * (docs/changelog/2026-12-14-member-messages-and-rg-suppression.md).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyRelayTicket } from '../../../src/lib/relay/relayTicket.js';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { runMemberMessages, RELAY_PURPOSE_MEMBER_MESSAGES } from '../../../src/lib/commander/memberMessages';

export const config = { maxDuration: 60 };
export const CRON_JOB_NAME = '/commander/internal/member-messages';

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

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
    if (dbErr) console.warn('[member-messages] run record failed:', dbErr.message);
  } catch (err) {
    console.warn('[member-messages] run record failed:', err?.message || err);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }
  const startedAt = Date.now();

  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) {
    await recordRun(null, { startedAt, ok: false, error: 'relay secret not configured' });
    return res.status(503).json({ ok: false, error: 'Relay Secret Not Configured' });
  }
  const payload = typeof req.body?.payload === 'string' ? req.body.payload : '';
  const ticket = verifyRelayTicket(req.headers['x-relay-ticket'], secret, RELAY_PURPOSE_MEMBER_MESSAGES, payload);
  if (!ticket.ok) {
    if (req.headers['x-relay-ticket']) await recordRun(null, { startedAt, ok: false, error: `ticket refused: ${ticket.reason}` });
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  let opts = {};
  try { opts = payload ? JSON.parse(payload) : {}; } catch { return res.status(400).json({ ok: false, error: 'Bad Payload' }); }
  const dry = opts?.dry === true;
  const onlyVenue = opts?.venue_id != null && Number.isInteger(Number(opts.venue_id)) ? Number(opts.venue_id) : null;

  const sb = admin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Database Not Configured' });
  try {
    const summary = await runMemberMessages(sb, { venueId: onlyVenue, dry });
    const ok = summary.failed === 0;
    if (!dry) await recordRun(sb, { startedAt, ok, result: summary, error: ok ? null : 'room run failed' });
    return res.status(ok ? 200 : 500).json({ ok, dry, ...summary });
  } catch (err) {
    console.warn('[member-messages] error:', err?.code || err?.message || 'unknown');
    await recordRun(sb, { startedAt, ok: false, error: String(err?.message || err).slice(0, 300) });
    return res.status(500).json({ ok: false, error: 'Internal Server Error' });
  }
}
