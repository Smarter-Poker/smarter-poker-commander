/**
 * Ephemeral Telemetry Retention & Cold Audit Archival Endpoint (P2-07 + P4-01)
 * POST | GET /api/commander/internal/telemetry-retention
 *
 * Dual authentication matching internal Commander probes:
 *   1. `X-Probe-Ticket: v1.<ms>.<hmac>` verified against `SUPABASE_JWT_SECRET`
 *      (`verifyProbeTicket` in `src/lib/probe/ticket.js`), OR
 *   2. Constant-time `CRON_SECRET` / `INTERNAL_API_KEY` Bearer check
 *      (`verifyInternalBearer`).
 *   Returns 503 if neither secret is configured, 401 on invalid credentials.
 *
 * Invokes `commander_prune_ephemeral_telemetry(p_heartbeat_days, p_print_job_days, p_audit_hot_days)`
 * to prune >7-day system health heartbeats & terminal print jobs and archive
 * >90-day audit log rows into `commander_audit_logs_archive`.
 * Records execution telemetry to `cron_execution_log`
 * (`job_name: '/commander/internal/telemetry-retention'`).
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { verifyProbeTicket } from '../../../src/lib/probe/ticket';

export const CRON_JOB_NAME = '/commander/internal/telemetry-retention';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('internal/telemetry-retention');
    _supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return _supabase;
}

/**
 * @param {any} req
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ ok: true } | { ok: false, status: number, code: string, error: string }}
 */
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

/**
 * Authorize via EITHER `x-probe-ticket` (`SUPABASE_JWT_SECRET`) OR internal Bearer (`CRON_SECRET` / `INTERNAL_API_KEY`).
 *
 * @param {any} req
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ ok: true, via: 'hub-ticket' | 'cron-secret' } | { ok: false, status: number, code: string, error: string, via: null }}
 */
export function verifyTelemetryRetentionAuth(req, env = process.env) {
  const ticketSecret = typeof env?.SUPABASE_JWT_SECRET === 'string' ? env.SUPABASE_JWT_SECRET.trim() : '';
  const rawHeaderTicket = req?.headers?.['x-probe-ticket'] ?? req?.headers?.['X-Probe-Ticket'];
  const rawTicket = Array.isArray(rawHeaderTicket) ? rawHeaderTicket[0] : rawHeaderTicket;

  if (ticketSecret && rawTicket) {
    const ticketCheck = verifyProbeTicket(rawTicket, ticketSecret);
    if (ticketCheck.ok) {
      return { ok: true, via: 'hub-ticket' };
    }
  }

  const bearerCheck = verifyInternalBearer(req, env);
  if (bearerCheck.ok) {
    return { ok: true, via: 'cron-secret' };
  }

  if (bearerCheck.status === 503 && ticketSecret) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Valid Probe Ticket Or Internal Bearer Token Required',
      via: null,
    };
  }

  return {
    ok: false,
    status: bearerCheck.status,
    code: bearerCheck.code,
    error: bearerCheck.error,
    via: null,
  };
}

/**
 * Best-effort, non-throwing telemetry write to `cron_execution_log`.
 *
 * @param {any} supabase
 * @param {{ startedAt: number, status: 'success' | 'error', result: any, error?: string | null }} entry
 */
async function recordRetentionRun(supabase, { startedAt, status, result, error = null }) {
  if (!supabase || typeof supabase.from !== 'function') return;
  try {
    const completedAtMs = Date.now();
    const insertChain = supabase
      .from('cron_execution_log')
      .insert({
        job_name: CRON_JOB_NAME,
        status,
        started_at: new Date(startedAt).toISOString(),
        completed_at: new Date(completedAtMs).toISOString(),
        duration_ms: Math.max(0, completedAtMs - startedAt),
        result,
        error: error || null,
      });

    const writeRes = typeof insertChain?.abortSignal === 'function'
      ? await insertChain.abortSignal(AbortSignal.timeout(4000))
      : await insertChain;
    if (writeRes?.error) {
      console.warn('[internal/telemetry-retention] cron_execution_log write warning:', writeRes.error.message || writeRes.error);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[internal/telemetry-retention] cron_execution_log write warning:', msg);
  }
}

/**
 * @param {any} req
 * @param {any} res
 */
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

    const auth = verifyTelemetryRetentionAuth(req);
    if (!auth.ok) {
      return res.status(auth.status).json({
        success: false,
        error: { code: auth.code, message: auth.error },
      });
    }

    const startedAt = Date.now();
    const src = req.method === 'POST' && req.body && typeof req.body === 'object' ? req.body : (req.query || {});
    const heartbeatDays = Math.max(1, Math.min(90, parseInt(String(src.heartbeat_days ?? ''), 10) || 7));
    const printJobDays = Math.max(1, Math.min(90, parseInt(String(src.print_job_days ?? ''), 10) || 7));
    const auditHotDays = Math.max(30, Math.min(3650, parseInt(String(src.audit_hot_days ?? ''), 10) || 90));

    const sb = getSupabase();
    const { data, error } = await sb.rpc('commander_prune_ephemeral_telemetry', {
      p_heartbeat_days: heartbeatDays,
      p_print_job_days: printJobDays,
      p_audit_hot_days: auditHotDays,
    });

    if (error) {
      const errMsg = String(error.message || error || 'Telemetry Retention Job Failed');
      console.error('[internal/telemetry-retention] RPC error:', errMsg);
      await recordRetentionRun(sb, {
        startedAt,
        status: 'error',
        result: { auth: auth.via },
        error: errMsg.slice(0, 500),
      });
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
      auth: auth.via,
      pruned_at: counts.pruned_at || new Date().toISOString(),
    };

    await recordRetentionRun(sb, {
      startedAt,
      status: 'success',
      result: resultPayload,
      error: null,
    });

    return res.status(200).json({
      success: true,
      job_name: CRON_JOB_NAME,
      data: resultPayload,
      ...resultPayload,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore telemetry reporting error */ }
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[internal/telemetry-retention] unexpected error:', msg);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
