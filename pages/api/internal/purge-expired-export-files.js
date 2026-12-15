/**
 * POST /api/internal/purge-expired-export-files
 *
 * Removes the Storage objects of expired export jobs (bucket
 * `commander-exports`, migration 20261211226000_commander_export_storage) and
 * stamps storage_purged_at on each job. The job rows stay, so Recent Exports
 * still lists them as Expired with Export Again.
 *
 * Why a route and not the database's hourly purge: Storage refuses direct
 * deletes from storage.objects ("Use the Storage API instead") and production
 * has no pg_net, so pg_cron cannot call out. The hourly
 * commander_purge_expired_exports() keeps clearing the old base64 file_url
 * payloads; this route removes the stored files. It has no schedule of its
 * own: the World Hub's daily digest calls it once on its claimed morning run
 * (07:00 America/Chicago) with a relay ticket (src/lib/relay/relayTicket.js, purpose
 * RELAY_PURPOSE_EXPORT_PURGE, signed with SUPABASE_JWT_SECRET). The exports
 * route also purges one room's expired files after each new export, so files
 * can also be removed between daily relay runs.
 *
 * Every ticketed call, refused ones too, is recorded in cron_execution_log as
 * /commander/internal/purge-expired-export-files with { purged, failed, checked }.
 *
 * Body: { payload: '{"limit":500}' } - optional; limit 1 to 5000 jobs a run.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyRelayTicket } from '../../../src/lib/relay/relayTicket.js';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { purgeExpiredExportObjects } from '../../../src/lib/commander/exportStorage';

export const config = { maxDuration: 60 };

/** The relay purpose this route accepts. The hub mints its ticket with the same string. */
export const RELAY_PURPOSE_EXPORT_PURGE = 'commander-export-purge';
export const CRON_JOB_NAME = '/commander/internal/purge-expired-export-files';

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
    if (dbErr) console.warn('[purge-expired-export-files] run record failed:', dbErr.message);
  } catch (err) {
    console.warn('[purge-expired-export-files] run record failed:', err?.message || err);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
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
  const ticket = verifyRelayTicket(req.headers['x-relay-ticket'], secret, RELAY_PURPOSE_EXPORT_PURGE, payload);
  if (!ticket.ok) {
    // Only a call that carried a ticket is recorded: an empty probe of the URL is not a run.
    if (req.headers['x-relay-ticket']) await recordRun(null, { startedAt, ok: false, error: `ticket refused: ${ticket.reason}` });
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  let opts = {};
  try { opts = payload ? JSON.parse(payload) : {}; } catch { return res.status(400).json({ ok: false, error: 'Bad Payload' }); }
  const limit = Number.isInteger(opts?.limit) ? opts.limit : 500;

  const sb = admin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Database Not Configured' });

  try {
    const result = await purgeExpiredExportObjects(sb, { limit });
    const ok = result.failed === 0;
    await recordRun(sb, {
      startedAt,
      ok,
      result: { purged: result.purged, failed: result.failed, checked: result.checked },
      error: ok ? null : result.errors[0] || 'purge failed',
    });
    return res.status(ok ? 200 : 500).json({ ok, purged: result.purged, failed: result.failed, checked: result.checked });
  } catch (err) {
    console.warn('[purge-expired-export-files] error:', err);
    await recordRun(sb, { startedAt, ok: false, error: String(err?.message || err).slice(0, 300) });
    return res.status(500).json({ ok: false, error: 'Internal Server Error' });
  }
}
