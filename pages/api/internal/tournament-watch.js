/**
 * POST /api/internal/tournament-watch
 *
 * The Open Claw entry point for the tournament watch (2026-12-14, Phase 4):
 * hourly `live` and nightly `money` checks of every real room's tournaments.
 * The rules are in src/lib/commander/tournamentWatch.js.
 *
 * Only caller: the World Hub dispatcher through the hub relay route
 * pages/api/internal/commander-tournament-watch.js, with `X-Relay-Ticket`
 * signed by SUPABASE_JWT_SECRET for the purpose `commander-tournament-watch`
 * over the body's `payload` string (src/lib/relay/relayTicket.js), the same
 * shape as floor-call-alerts.js. Body: { payload: '{"mode":"live"}' } or
 * '{"mode":"money"}'. Each run is recorded in cron_execution_log as
 * /commander/internal/tournament-watch/<mode>.
 *
 * 200 when nothing is wrong; 500 with the problems when any check failed, so
 * the dispatcher's critical-job alert pages. Read-only.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyRelayTicket } from '../../../src/lib/relay/relayTicket.js';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { runTournamentWatch, RELAY_PURPOSE_TOURNAMENT_WATCH, WATCH_MODES } from '../../../src/lib/commander/tournamentWatch';
import { buildReconciliation } from '../tournaments/[id]/reconciliation';

export const config = { maxDuration: 60 };
export const CRON_JOB_PREFIX = '/commander/internal/tournament-watch';

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function recordRun(sb, { mode, startedAt, ok, result, error }) {
  try {
    const client = sb || admin();
    if (!client) return;
    const { error: dbErr } = await client.from('cron_execution_log').insert({
      job_name: `${CRON_JOB_PREFIX}/${mode || 'unknown'}`,
      status: ok ? 'success' : 'error',
      started_at: new Date(startedAt).toISOString(),
      completed_at: new Date().toISOString(),
      duration_ms: Date.now() - startedAt,
      result: result || null,
      error: error || null,
    });
    if (dbErr) console.warn('[tournament-watch] run record failed:', dbErr.message);
  } catch (err) {
    console.warn('[tournament-watch] run record failed:', err?.message || err);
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
  if (!secret) return res.status(503).json({ ok: false, error: 'Relay Secret Not Configured' });

  const payload = typeof req.body?.payload === 'string' ? req.body.payload : '';
  const ticket = verifyRelayTicket(req.headers['x-relay-ticket'], secret, RELAY_PURPOSE_TOURNAMENT_WATCH, payload);
  if (!ticket.ok) return res.status(401).json({ ok: false, error: 'Unauthorized' });

  let opts;
  try { opts = payload ? JSON.parse(payload) : {}; } catch { return res.status(400).json({ ok: false, error: 'Bad Payload' }); }
  const mode = opts?.mode;
  if (!WATCH_MODES.includes(mode)) return res.status(400).json({ ok: false, error: 'Mode Must Be Live Or Money' });

  const sb = admin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Database Not Configured' });
  try {
    const summary = await runTournamentWatch(sb, { mode, build: buildReconciliation });
    const ok = summary.ok && !summary.error;
    await recordRun(sb, { mode, startedAt, ok, result: summary, error: summary.error || (ok ? null : `${summary.problems.length} Problem(s)`) });
    const body = { ...summary, ok };
    return res.status(ok ? 200 : 500).json(body);
  } catch (err) {
    console.warn('[tournament-watch] run failed:', err?.message || err);
    await recordRun(sb, { mode, startedAt, ok: false, error: String(err?.message || err).slice(0, 300) });
    return res.status(500).json({ ok: false, mode, error: 'Tournament Watch Failed' });
  }
}
