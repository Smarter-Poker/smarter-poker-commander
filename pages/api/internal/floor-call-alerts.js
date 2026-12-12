/**
 * POST /api/internal/floor-call-alerts
 *
 * Sends the phone alert for an urgent floor call nobody has claimed (1 minute:
 * floor staff on shift; 3 minutes: managers and owners). The rules and the
 * never-twice claim are in src/lib/commander/floorCallAlerts.js.
 *
 * Two callers:
 *  - The World Hub dispatcher (Open Claw, CLAUDE.md section 4) through a hub
 *    relay route, with `X-Relay-Ticket` signed by SUPABASE_JWT_SECRET for the
 *    purpose `commander-floor-call-alerts` over the body's `payload` string
 *    (src/lib/relay/relayTicket.js). Every room is checked. Each ticket run is
 *    recorded in cron_execution_log as /commander/internal/floor-call-alerts.
 *    Body: { payload: '{"dry":true,"venue_id":123}' }, both optional; `dry`
 *    reports what is due without claiming or sending.
 *  - An open Floor Calls screen, with its staff session, when one of its
 *    room's urgent calls falls due. Only that room is checked. The answer
 *    carries `next_due_ms` so the screen knows when to ask again.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyRelayTicket } from '../../../src/lib/relay/relayTicket.js';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { runFloorCallAlerts, RELAY_PURPOSE_FLOOR_CALL_ALERTS } from '../../../src/lib/commander/floorCallAlerts';

export const config = { maxDuration: 30 };
export const CRON_JOB_NAME = '/commander/internal/floor-call-alerts';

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
    if (dbErr) console.warn('[floor-call-alerts] run record failed:', dbErr.message);
  } catch (err) {
    console.warn('[floor-call-alerts] run record failed:', err?.message || err);
  }
}

function brief(summary) {
  return {
    checked: summary.checked,
    sent: summary.sent,
    failed: summary.failed,
    skipped: summary.skipped || null,
    alerts: summary.alerts.map((a) => ({ call_id: a.call_id, venue_id: a.venue_id, stage: a.stage, recipients: a.recipients, sent: a.sent, skipped: a.skipped || null })),
    skipped_rooms: summary.skipped_rooms,
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }
  const startedAt = Date.now();

  // An open Floor Calls screen: its own room only.
  if (req.headers['x-staff-session'] && !req.headers['x-relay-ticket']) {
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (staff.venue_id === undefined || staff.venue_id === null || staff.venue_id === '') {
      return res.status(403).json({ ok: false, error: 'You Are Not Staff At This Venue' });
    }
    const sb = admin();
    if (!sb) return res.status(503).json({ ok: false, error: 'Database Not Configured' });
    try {
      const summary = await runFloorCallAlerts(sb, { venueId: staff.venue_id });
      const ok = !summary.error;
      return res.status(ok ? 200 : 500).json({ ok, sent: summary.sent, skipped: summary.skipped || summary.skipped_rooms[String(staff.venue_id)] || null, next_due_ms: summary.next_due_ms });
    } catch (err) {
      console.warn('[floor-call-alerts] room sweep failed:', err?.message || err);
      return res.status(500).json({ ok: false, error: 'Internal Server Error' });
    }
  }

  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) {
    await recordRun(null, { startedAt, ok: false, error: 'relay secret not configured' });
    return res.status(503).json({ ok: false, error: 'Relay Secret Not Configured' });
  }
  const payload = typeof req.body?.payload === 'string' ? req.body.payload : '';
  const ticket = verifyRelayTicket(req.headers['x-relay-ticket'], secret, RELAY_PURPOSE_FLOOR_CALL_ALERTS, payload);
  if (!ticket.ok) {
    // Only a call that carried a ticket is recorded: an empty probe of the URL is not a run.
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
    const summary = await runFloorCallAlerts(sb, { venueId: onlyVenue, dry });
    const ok = !summary.error;
    const body = { ok, ...brief(summary) };
    if (!dry) await recordRun(sb, { startedAt, ok, result: brief(summary), error: summary.error || null });
    return res.status(ok ? 200 : 500).json(body);
  } catch (err) {
    console.warn('[floor-call-alerts] error:', err);
    await recordRun(sb, { startedAt, ok: false, error: String(err?.message || err).slice(0, 300) });
    return res.status(500).json({ ok: false, error: 'Internal Server Error' });
  }
}
