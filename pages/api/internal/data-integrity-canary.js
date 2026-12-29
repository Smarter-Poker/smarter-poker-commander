/**
 * Financial Data-Integrity Canary Endpoint (Phase 7 - P7-15)
 * GET | POST /api/internal/data-integrity-canary
 *
 * Constant-time CRON_SECRET Bearer authentication failing closed with 503 when
 * CRON_SECRET is unconfigured and 401 when missing or mismatched.
 * Scans critical financial tables for orphaned rows with `venue_id IS NULL`
 * and returns a structured pass/fail integrity report.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

export const CRITICAL_FINANCIAL_TABLES = Object.freeze([
  'commander_cash_transactions',
  'commander_vault_transactions',
  'commander_dealer_toke_seals',
  'commander_audit_logs',
  'commander_tournament_entries',
]);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('internal/data-integrity-canary');
    _supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return _supabase;
}

/**
 * Constant-time CRON_SECRET Bearer verification failing closed with 503/401.
 */
export function verifyDataIntegrityCanaryBearer(req, env = process.env) {
  const configured = typeof env?.CRON_SECRET === 'string' ? env.CRON_SECRET.trim() : '';
  if (!configured) {
    return {
      ok: false,
      status: 503,
      code: 'SECRET_NOT_CONFIGURED',
      error: 'CRON_SECRET Is Not Configured',
    };
  }

  const rawAuth = String(req?.headers?.authorization || req?.headers?.Authorization || '').trim();
  const presented = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : '';
  if (!presented) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Valid CRON_SECRET Bearer Token Required',
    };
  }

  const presentedDigest = crypto.createHash('sha256').update(presented, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(configured, 'utf8').digest();
  if (!crypto.timingSafeEqual(presentedDigest, expectedDigest)) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Invalid CRON_SECRET Bearer Token',
    };
  }

  return { ok: true };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const auth = verifyDataIntegrityCanaryBearer(req);
    if (!auth.ok) {
      return res.status(auth.status).json({
        success: false,
        error: { code: auth.code, message: auth.error },
      });
    }

    const sb = getSupabase();
    const checkedAt = new Date().toISOString();
    const tables = [];
    let totalOrphans = 0;
    let queryErrors = 0;

    for (const table of CRITICAL_FINANCIAL_TABLES) {
      try {
        const { count, error } = await sb
          .from(table)
          .select('id', { count: 'exact', head: true })
          .is('venue_id', null);

        if (error) {
          queryErrors += 1;
          tables.push({
            table,
            status: 'error',
            null_venue_id_count: null,
            error: String(error.message || 'Query Error').slice(0, 200),
          });
        } else {
          const orphanCount = Number(count) || 0;
          totalOrphans += orphanCount;
          tables.push({
            table,
            status: orphanCount === 0 ? 'pass' : 'fail',
            null_venue_id_count: orphanCount,
          });
        }
      } catch (tableErr) {
        queryErrors += 1;
        tables.push({
          table,
          status: 'error',
          null_venue_id_count: null,
          error: String(tableErr?.message || tableErr || 'Unexpected Error').slice(0, 200),
        });
      }
    }

    const passed = totalOrphans === 0 && queryErrors === 0;

    return res.status(200).json({
      success: true,
      data: {
        status: passed ? 'pass' : 'fail',
        passed,
        checked_at: checkedAt,
        tables_checked: CRITICAL_FINANCIAL_TABLES.length,
        total_orphans: totalOrphans,
        query_errors: queryErrors,
        tables,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/internal/data-integrity-canary] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
