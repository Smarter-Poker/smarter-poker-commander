/**
 * Who may run an internal probe job (2026-12-18, cashier probe and cage
 * reconciliation).
 *
 * The same two credentials /api/internal/login-bridge-probe accepts (CLAUDE.md
 * section 4), in one place so the cashier routes cannot drift from it:
 *   - `X-Probe-Ticket` minted by a World Hub relay with SUPABASE_JWT_SECRET
 *     (src/lib/probe/ticket.js, byte-identical to the hub's copy). This is the
 *     path the Open Claw dispatcher uses: dispatcher -> hub (CRON_SECRET) ->
 *     here (ticket), so no copy of CRON_SECRET has to live on this project.
 *   - `Authorization: Bearer <CRON_SECRET>` (timing-safe) when CRON_SECRET on
 *     this project matches. Kept as a manual/curl path.
 *
 * Returns { ok: true, via } or { ok: false, status, body }. 503 only when
 * NEITHER secret is configured: a loud "not configured", never a silent pass.
 */
import crypto from 'crypto';
import { verifyProbeTicket } from './ticket.js';

export function bearerMatches(req, secret) {
  const header = String(req?.headers?.authorization || '');
  const presented = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!presented || !secret) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(String(secret));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function authorizeInternalProbe(req, env = process.env) {
  const cronSecret = env.CRON_SECRET;
  const ticketSecret = env.SUPABASE_JWT_SECRET;
  if (!cronSecret && !ticketSecret) {
    return {
      ok: false,
      status: 503,
      body: { ok: false, error: 'Neither SUPABASE_JWT_SECRET (hub relay ticket) nor CRON_SECRET is configured on the commander project' },
    };
  }
  const ticket = verifyProbeTicket(req?.headers?.['x-probe-ticket'], ticketSecret);
  if (ticket.ok) return { ok: true, via: 'hub-ticket' };
  if (bearerMatches(req, cronSecret)) return { ok: true, via: 'cron-secret' };
  return { ok: false, status: 401, body: { ok: false, error: 'Unauthorized', ticket: ticket.reason } };
}

/**
 * One cron_execution_log row per run, as the hub's cron routes write, so the
 * hub's liveness and staleness watchdogs see this job. Fail-open: telemetry
 * never changes the job's answer.
 */
export async function recordCronRun(client, { jobName, startedAt, ok, result, error, tag = '[internal-job]' }) {
  try {
    if (!client) return;
    const { error: dbErr } = await client.from('cron_execution_log').insert({
      job_name: jobName,
      status: ok ? 'success' : 'error',
      started_at: new Date(startedAt).toISOString(),
      completed_at: new Date().toISOString(),
      duration_ms: Date.now() - startedAt,
      result: result || null,
      error: error ? String(error).slice(0, 500) : null,
    });
    if (dbErr) console.warn(`${tag} cron_execution_log write failed:`, dbErr.message);
  } catch (err) {
    console.warn(`${tag} cron_execution_log write failed:`, err?.message || err);
  }
}
