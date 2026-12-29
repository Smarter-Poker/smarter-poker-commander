/**
 * Proactive Regulatory & Tax Deadline Pager API (P7-04)
 * GET | POST /api/commander/internal/compliance-deadline-pager
 *
 * Security:
 *   - Constant-time `CRON_SECRET` Bearer authentication via SHA-256 + `crypto.timingSafeEqual`
 *   - Fails closed with HTTP 503 (`CRON_SECRET_UNCONFIGURED`) when `CRON_SECRET` is missing
 *   - Fails closed with HTTP 401 (`UNAUTHORIZED`) when Bearer token is missing or invalid
 *   - Always sets `Cache-Control: private, no-store`
 *
 * Behavior:
 *   - Queries pending unfiled `commander_ctr_filings` rows (bounded `.limit(500)`)
 *   - Evaluates Day 10 / Day 12 / Day 14 / Day 15+ CTR escalations and annual
 *     IRS W-2G (Jan 31) & Form 8027 (Feb 28) 21-day alerts
 *   - Logs deduplicated alerts to `cron_execution_log` (best-effort, non-throwing)
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { evaluateComplianceDeadlines } from '../../../src/lib/commander/complianceDeadlineEvaluator';

export const CRON_JOB_NAME = '/commander/internal/compliance-deadline-pager';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('internal/compliance-deadline-pager');
    _supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return _supabase;
}

/**
 * Verify `Authorization: Bearer <CRON_SECRET>` in constant time.
 */
export function verifyCronSecretBearer(req, env = process.env) {
  const configured = typeof env?.CRON_SECRET === 'string' ? env.CRON_SECRET.trim() : '';
  if (!configured) {
    return { configured: false, authorized: false };
  }

  const rawAuth = String(req?.headers?.authorization || req?.headers?.Authorization || '').trim();
  if (!rawAuth.startsWith('Bearer ')) {
    return { configured: true, authorized: false };
  }

  const presented = rawAuth.slice(7).trim();
  if (!presented) {
    return { configured: true, authorized: false };
  }

  const a = crypto.createHash('sha256').update(presented, 'utf8').digest();
  const b = crypto.createHash('sha256').update(configured, 'utf8').digest();
  return { configured: true, authorized: crypto.timingSafeEqual(a, b) };
}

async function logPagerExecution(supabase, { startedAt, status, result, error = null }) {
  if (!supabase || typeof supabase.from !== 'function') return;
  try {
    const completedAt = Date.now();
    const { error: insertErr } = await supabase.from('cron_execution_log').insert({
      job_name: CRON_JOB_NAME,
      status,
      started_at: new Date(startedAt).toISOString(),
      completed_at: new Date(completedAt).toISOString(),
      duration_ms: Math.max(0, completedAt - startedAt),
      result,
      error,
    });
    if (insertErr) {
      console.warn('[compliance-deadline-pager] cron_execution_log insert warning:', insertErr.message || insertErr);
    }
  } catch {
    // Non-fatal telemetry failure
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const startedAt = Date.now();

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const auth = verifyCronSecretBearer(req, process.env);
    if (!auth.configured) {
      return res.status(503).json({
        success: false,
        error: {
          code: 'CRON_SECRET_UNCONFIGURED',
          message: 'Compliance Deadline Pager Is Unavailable: CRON_SECRET Is Not Configured',
        },
      });
    }

    if (!auth.authorized) {
      return res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Invalid Or Missing Bearer Authorization' },
      });
    }

    const supabase = getSupabase();

    const { data: rows, error: queryErr } = await supabase
      .from('commander_ctr_filings')
      .select('id, venue_id, business_date, due_date, filed_at, bsa_id, player_key, total_cash_in, total_cash_out')
      .is('filed_at', null)
      .order('business_date', { ascending: true })
      .limit(500);

    if (queryErr) {
      await logPagerExecution(supabase, {
        startedAt,
        status: 'error',
        result: null,
        error: queryErr.message || 'CTR Query Failed',
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Pending CTR Filings' },
      });
    }

    const evaluation = evaluateComplianceDeadlines({
      ctrFilings: Array.isArray(rows) ? rows : [],
      now: new Date(),
    });

    const deduplicatedKeys = evaluation.alerts.map((a) => a.dedupe_key);

    await logPagerExecution(supabase, {
      startedAt,
      status: 'success',
      result: {
        summary: evaluation.summary,
        deduplicated_keys: deduplicatedKeys,
      },
      error: null,
    });

    return res.status(200).json({
      success: true,
      data: {
        ...evaluation,
        deduplicated_keys: deduplicatedKeys,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Compliance Deadline Pager Failed' },
      });
    }
  }
}
