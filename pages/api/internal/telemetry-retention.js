/**
 * Ephemeral Telemetry Retention & Cold Audit Archival Endpoint (P2-07)
 * POST | GET /api/commander/internal/telemetry-retention
 *
 * Guarded strictly by constant-time CRON_SECRET / INTERNAL_API_KEY Bearer check
 * (returns 503 if secret env is unconfigured, 401 on mismatch — never falls back
 * to unauthenticated access).
 *
 * Invokes `commander_prune_ephemeral_telemetry(p_heartbeat_days, p_print_job_days, p_audit_hot_days)`
 * to prune >7-day system health heartbeats & terminal print jobs and archive
 * >90-day audit log rows into `commander_audit_logs_archive`.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('internal/telemetry-retention');
    _supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return _supabase;
}

export function verifyInternalBearer(req, env = process.env) {
  const configuredSecrets = [env?.CRON_SECRET, env?.INTERNAL_API_KEY]
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter((s) => s.length > 0);

  if (configuredSecrets.length === 0) {
    return {
      ok: false,
      status: 503,
      code: 'SECRET_NOT_CONFIGURED',
      error: 'Internal Telemetry Retention Secret Is Not Configured',
    };
  }

  const rawAuth = String(req?.headers?.authorization || req?.headers?.Authorization || '').trim();
  const presented = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : '';
  if (!presented) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Valid Internal Bearer Token Required',
    };
  }

  const presentedDigest = crypto.createHash('sha256').update(presented, 'utf8').digest();
  let matched = false;
  for (const secret of configuredSecrets) {
    const expectedDigest = crypto.createHash('sha256').update(secret, 'utf8').digest();
    if (crypto.timingSafeEqual(presentedDigest, expectedDigest)) {
      matched = true;
    }
  }

  if (!matched) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Invalid Internal Bearer Token',
    };
  }
  return { ok: true };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!['GET', 'POST'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const auth = verifyInternalBearer(req);
    if (!auth.ok) {
      return res.status(auth.status).json({
        success: false,
        error: { code: auth.code, message: auth.error },
      });
    }

    const src = req.method === 'POST' && req.body && typeof req.body === 'object' ? req.body : (req.query || {});
    const heartbeatDays = Math.max(1, Math.min(90, parseInt(src.heartbeat_days, 10) || 7));
    const printJobDays = Math.max(1, Math.min(90, parseInt(src.print_job_days, 10) || 7));
    const auditHotDays = Math.max(30, Math.min(3650, parseInt(src.audit_hot_days, 10) || 90));

    const sb = getSupabase();
    const { data, error } = await sb.rpc('commander_prune_ephemeral_telemetry', {
      p_heartbeat_days: heartbeatDays,
      p_print_job_days: printJobDays,
      p_audit_hot_days: auditHotDays,
    });

    if (error) {
      console.error('[internal/telemetry-retention] RPC error:', error.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Telemetry Retention Job Failed' },
      });
    }

    const counts = data && typeof data === 'object' ? data : {};
    const resultPayload = {
      system_health_deleted: Number(counts.system_health_deleted) || 0,
      print_jobs_deleted: Number(counts.print_jobs_deleted) || 0,
      rate_limits_deleted: Number(counts.rate_limits_deleted) || 0,
      audit_logs_archived: Number(counts.audit_logs_archived) || 0,
      retention_policy: {
        heartbeat_days: heartbeatDays,
        print_job_days: printJobDays,
        audit_hot_days: auditHotDays,
      },
      pruned_at: counts.pruned_at || new Date().toISOString(),
    };

    return res.status(200).json({
      success: true,
      data: resultPayload,
      ...resultPayload,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore telemetry reporting error */ }
    console.error('[internal/telemetry-retention] unexpected error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
