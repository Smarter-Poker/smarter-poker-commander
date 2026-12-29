/**
 * Live Automated Probe & Cron Health Read-Only Endpoint (Phase-5 P5-05)
 * GET /api/commander/admin/probe-health  (pages/api/admin/probe-health.js)
 *
 * Returns the latest `cron_execution_log` row for each core Commander probe
 * and scheduled cron job so managers/owners on `/commander/system-info` can
 * confirm every automated safeguard is running on schedule.
 *
 * Security & contract:
 *   - Read-only (`GET` only; 405 otherwise)
 *   - `Cache-Control: private, no-store`
 *   - `applyRateLimit(req, res, LIMITS.read)`
 *   - `guardStaff` + `MANAGER_ROLES` (`owner`, `manager`, `admin`)
 *   - Answers 503 on database read error (never an empty "all green" list)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

/**
 * @typedef {{
 *   key: string,
 *   job_name: string,
 *   label: string,
 *   cadence_minutes: number,
 *   stale_after_minutes: number
 * }} ProbeJobSpec
 *
 * @typedef {{
 *   id?: string | number | null,
 *   job_name: string,
 *   status?: string | null,
 *   started_at?: string | null,
 *   completed_at?: string | null,
 *   duration_ms?: number | null,
 *   error?: string | null
 * }} CronLogRow
 */

/** @type {readonly ProbeJobSpec[]} */
export const MONITORED_PROBE_JOBS = Object.freeze([
  {
    key: 'login-bridge-probe',
    job_name: '/commander/internal/login-bridge-probe',
    label: 'Login Bridge Probe',
    cadence_minutes: 15,
    stale_after_minutes: 60,
  },
  {
    key: 'cashier-probe',
    job_name: '/commander/internal/cashier-probe',
    label: 'Cashier Probe',
    cadence_minutes: 60,
    stale_after_minutes: 180,
  },
  {
    key: 'cage-reconciliation',
    job_name: '/commander/internal/cage-reconciliation',
    label: 'Cage Reconciliation',
    cadence_minutes: 1440,
    stale_after_minutes: 1680,
  },
  {
    key: 'telemetry-retention',
    job_name: '/commander/internal/telemetry-retention',
    label: 'Telemetry Retention',
    cadence_minutes: 1440,
    stale_after_minutes: 1680,
  },
  {
    key: 'credential-expiry-watch',
    job_name: '/commander/internal/credential-expiry-watch',
    label: 'Credential Expiry Watch',
    cadence_minutes: 1440,
    stale_after_minutes: 1680,
  },
  {
    key: 'tournament-watch/live',
    job_name: '/commander/internal/tournament-watch/live',
    label: 'Tournament Watch (Live)',
    cadence_minutes: 15,
    stale_after_minutes: 60,
  },
  {
    key: 'tournament-watch/money',
    job_name: '/commander/internal/tournament-watch/money',
    label: 'Tournament Watch (Money)',
    cadence_minutes: 60,
    stale_after_minutes: 180,
  },
  {
    key: 'floor-call-alerts',
    job_name: '/commander/internal/floor-call-alerts',
    label: 'Floor Call Alerts',
    cadence_minutes: 5,
    stale_after_minutes: 30,
  },
  {
    key: 'tournament-alerts',
    job_name: '/commander/internal/tournament-alerts',
    label: 'Tournament Alerts',
    cadence_minutes: 5,
    stale_after_minutes: 30,
  },
]);

export const PROBE_JOB_NAMES = Object.freeze(MONITORED_PROBE_JOBS.map((j) => j.job_name));
export const READ_FAILED_MESSAGE = 'Automated Probe Health Could Not Be Read. Try Again';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('admin/probe-health'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return _supabase;
}

/**
 * Pure summary builder: pairs each monitored probe spec with its latest
 * `cron_execution_log` row and evaluates `ok` / `failed` / `stale` / `never_run`.
 *
 * @param {CronLogRow[]} rows
 * @param {number} [nowMs]
 */
export function buildProbeHealthSummary(rows, nowMs = Date.now()) {
  /** @type {Map<string, CronLogRow>} */
  const latestByJob = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.job_name !== 'string') continue;
    const prev = latestByJob.get(row.job_name);
    const rowTs = Date.parse(String(row.started_at || row.completed_at || '')) || 0;
    const prevTs = prev ? (Date.parse(String(prev.started_at || prev.completed_at || '')) || 0) : -1;
    if (!prev || rowTs > prevTs) {
      latestByJob.set(row.job_name, row);
    }
  }

  let healthyCount = 0;
  let failedCount = 0;
  let staleCount = 0;
  let neverRunCount = 0;

  const probes = MONITORED_PROBE_JOBS.map((spec) => {
    const row = latestByJob.get(spec.job_name) || null;
    if (!row) {
      neverRunCount += 1;
      return {
        key: spec.key,
        job_name: spec.job_name,
        label: spec.label,
        cadence_minutes: spec.cadence_minutes,
        stale_after_minutes: spec.stale_after_minutes,
        health: 'never_run',
        last_status: null,
        started_at: null,
        completed_at: null,
        duration_ms: null,
        age_minutes: null,
        error: null,
      };
    }

    const rawStatus = String(row.status || '').toLowerCase();
    const isOkStatus = rawStatus === 'success' || rawStatus === 'ok' || rawStatus === 'completed';
    const ts = Date.parse(String(row.completed_at || row.started_at || ''));
    const ageMinutes = Number.isFinite(ts) ? Math.max(0, Math.round((nowMs - ts) / 60000)) : null;

    /** @type {'ok' | 'failed' | 'stale'} */
    let health = 'ok';
    if (!isOkStatus) {
      health = 'failed';
      failedCount += 1;
    } else if (ageMinutes !== null && ageMinutes > spec.stale_after_minutes) {
      health = 'stale';
      staleCount += 1;
    } else {
      healthyCount += 1;
    }

    return {
      key: spec.key,
      job_name: spec.job_name,
      label: spec.label,
      cadence_minutes: spec.cadence_minutes,
      stale_after_minutes: spec.stale_after_minutes,
      health,
      last_status: row.status || null,
      started_at: row.started_at || null,
      completed_at: row.completed_at || null,
      duration_ms: typeof row.duration_ms === 'number' ? row.duration_ms : null,
      age_minutes: ageMinutes,
      error: row.error ? String(row.error).slice(0, 240) : null,
    };
  });

  return {
    checked_at: new Date(nowMs).toISOString(),
    total: MONITORED_PROBE_JOBS.length,
    healthy_count: healthyCount,
    failed_count: failedCount,
    stale_count: staleCount,
    never_run_count: neverRunCount,
    probes,
  };
}

/**
 * Fetch the latest `cron_execution_log` rows for every monitored probe job.
 * Runs a shared batch read first, then falls back per missing job so high-frequency
 * jobs (5 min) can never push daily jobs out of the window.
 *
 * @param {any} db
 * @returns {Promise<CronLogRow[]>}
 */
export async function readLatestProbeRows(db) {
  const batchLimit = 200;
  const batch = await db
    .from('cron_execution_log')
    .select('id, job_name, status, started_at, completed_at, duration_ms, error')
    .in('job_name', [...PROBE_JOB_NAMES])
    .order('started_at', { ascending: false })
    .limit(batchLimit);

  if (batch?.error) throw batch.error;
  /** @type {CronLogRow[]} */
  const rows = Array.isArray(batch?.data) ? [...batch.data] : [];

  if (rows.length >= batchLimit) {
    const seen = new Set(rows.map((r) => r?.job_name));
    const missing = PROBE_JOB_NAMES.filter((name) => !seen.has(name));
    if (missing.length > 0) {
      const older = await db
        .from('cron_execution_log')
        .select('id, job_name, status, started_at, completed_at, duration_ms, error')
        .in('job_name', missing)
        .order('started_at', { ascending: false })
        .limit(missing.length * 4);
      if (older?.error) throw older.error;
      if (Array.isArray(older?.data)) rows.push(...older.data);
    }
  }

  return rows;
}

/**
 * @param {any} res
 * @param {number} status
 * @param {string} code
 * @param {string} message
 */
function refuse(res, status, code, message) {
  return res.status(status).json({ success: false, error: { code, message } });
}

/**
 * @param {any} req
 * @param {any} res
 */
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return undefined;
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return refuse(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
    }

    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Probe Health')) return undefined;

    try {
      const db = getSupabase();
      const rows = await readLatestProbeRows(db);
      const summary = buildProbeHealthSummary(rows, Date.now());
      return res.status(200).json({ success: true, data: summary });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[admin/probe-health] read failed:', msg);
      return refuse(res, 503, 'READ_FAILED', READ_FAILED_MESSAGE);
    }
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch {
      /* response still sent below */
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[admin/probe-health]', msg);
    if (!res.headersSent) return refuse(res, 500, 'SERVER_ERROR', 'Internal Server Error');
    return undefined;
  }
}
