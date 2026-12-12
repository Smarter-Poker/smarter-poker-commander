/**
 * Live Operations & Compliance Health API (R4 Item #12)
 * GET /api/commander/reports/system-health-ops[?venue_id=X]
 *
 * Aggregates live venue operational and compliance telemetry:
 *  - Audit hash-chain checkpoints & nightly anchors
 *  - Scheduled job heartbeats (cron_execution_log) + missed-heartbeat alerts
 *  - Open / Day-12 warning / Day-15 overdue Title 31 CTR filings
 *  - Private export storage usage, failed jobs & unpurged expired artifacts
 *  - Connected accounting providers (QuickBooks / Xero) & recent post failures
 *
 * Fail-closed: if any critical compliance/audit source cannot be read,
 * answers 503 instead of reporting "healthy" on empty data.
 *
 * Auth: STAFF + EXPORT POLICY (guardStaff + denyExportPermission + denyCrossVenue). private, no-store.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyExportPermission } from '../../../src/lib/commander/exportPermissions';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { evaluateSystemHealthOps, MONITORED_CRON_JOBS } from '../../../src/lib/commander/systemHealthOps';

export const OPS_PAGED_MAX_ROWS = 5000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/system-health-ops');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function safePaged(buildQuery) {
  return readAllPages(buildQuery, { maxRows: OPS_PAGED_MAX_ROWS })
    .then(
      (r) => ({ data: r.rows, truncated: r.truncated, error: null }),
      (error) => ({ data: null, truncated: false, error })
    );
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyExportPermission(res, staff, 'system_health_ops', 'System Health Operations')) return;

    const rawVenueId = req.query?.venue_id ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'System Health Operations')) return;

    const supabase = getSupabase();
    const now = new Date();
    const nowIso = now.toISOString();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const todayKey = businessDateKey(now, timeZone, rolloverHour);
    const thirtyDaysAgoIso = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const exportSelectCols = 'id, venue_id, export_type, status, row_count, file_size, storage_path, file_url, storage_purged_at, expires_at, created_at, completed_at, error_message';

    const [
      checkpointsRes,
      anchorsRes,
      cronLogsRes,
      ctrRes,
      recentExportsRes,
      expiredUnpurgedExportsRes,
      acctConnRes,
      acctPostsRes,
    ] = await Promise.all([
      supabase
        .from('commander_audit_chain_checkpoints')
        .select('venue_key, chain_seq, entry_hash, checked_at')
        .eq('venue_key', venueId)
        .order('chain_seq', { ascending: false })
        .limit(50),
      supabase
        .from('commander_audit_chain_anchors')
        .select('id, venue_key, anchor_date, head_seq, head_hash, verified, reason, anchored_at')
        .eq('venue_key', venueId)
        .order('anchored_at', { ascending: false })
        .limit(30),
      supabase
        .from('cron_execution_log')
        .select('id, job_name, status, started_at, completed_at, duration_ms, result, error')
        .in('job_name', MONITORED_CRON_JOBS)
        .order('started_at', { ascending: false })
        .limit(200),
      safePaged(() =>
        supabase
          .from('commander_ctr_filings')
          .select('id, venue_id, business_date, player_key, player_name, total_cash_in, total_cash_out, due_date, filed_at, bsa_id')
          .eq('venue_id', venueId)
          .is('filed_at', null)
      ),
      safePaged(() =>
        supabase
          .from('commander_export_jobs')
          .select(exportSelectCols)
          .eq('venue_id', venueId)
          .gte('created_at', thirtyDaysAgoIso)
      ),
      // Eliminate the 30-day blind spot: check ALL expired unpurged rows regardless of created_at age
      // (including legacy rows stored in file_url).
      safePaged(() =>
        supabase
          .from('commander_export_jobs')
          .select(exportSelectCols)
          .eq('venue_id', venueId)
          .lt('expires_at', nowIso)
          .is('storage_purged_at', null)
      ),
      supabase
        .from('commander_accounting_connections')
        .select('venue_id, provider, org_name, connected_at, disconnected_at, token_expires_at')
        .eq('venue_id', venueId)
        .limit(20),
      supabase
        .from('commander_accounting_posts')
        .select('id, venue_id, provider, business_date, status, provider_ref, ambiguous, created_at, posted_at, error')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(100),
    ]);

    const { data: checkpoints, error: checkpointsErr } = checkpointsRes;
    const { data: anchors, error: anchorsErr } = anchorsRes;
    const { data: cronLogs, error: cronErr } = cronLogsRes;
    const { data: ctrFilings, error: ctrErr } = ctrRes;
    const exportsErr = recentExportsRes.error || expiredUnpurgedExportsRes.error;
    const { data: accountingConnections, error: acctConnErr } = acctConnRes;
    const { data: accountingPosts, error: acctPostsErr } = acctPostsRes;

    // Deduplicate recent + all-time expired-unpurged export rows by id, and never
    // forward raw legacy file_url contents — only boolean presence for artifact accounting.
    const exportJobsById = new Map();
    for (const row of [
      ...(Array.isArray(recentExportsRes.data) ? recentExportsRes.data : []),
      ...(Array.isArray(expiredUnpurgedExportsRes.data) ? expiredUnpurgedExportsRes.data : []),
    ]) {
      if (!row) continue;
      const key = row.id != null ? String(row.id) : `${row.export_type || 'export'}:${row.created_at || ''}:${exportJobsById.size}`;
      if (!exportJobsById.has(key)) {
        const { file_url: rawFileUrl, ...rest } = row;
        exportJobsById.set(key, {
          ...rest,
          has_file_url: Boolean(rawFileUrl),
        });
      }
    }
    const exportJobs = [...exportJobsById.values()];

    // Critical compliance & heartbeat sources fail closed so a DB outage is
    // never misrepresented as "Healthy".
    const criticalFailures = [];
    if (checkpointsErr) {
      console.error('[reports/system-health-ops] audit checkpoints failed:', checkpointsErr.message || checkpointsErr);
      criticalFailures.push('audit_chain_checkpoints');
    }
    if (anchorsErr) {
      console.error('[reports/system-health-ops] audit anchors failed:', anchorsErr.message || anchorsErr);
      criticalFailures.push('audit_chain_anchors');
    }
    if (cronErr) {
      console.error('[reports/system-health-ops] cron_execution_log failed:', cronErr.message || cronErr);
      criticalFailures.push('cron_execution_log');
    }
    if (ctrErr) {
      console.error('[reports/system-health-ops] ctr filings failed:', ctrErr.message || ctrErr);
      criticalFailures.push('ctr_filings');
    }

    if (criticalFailures.length > 0) {
      return res.status(503).json({
        success: false,
        error: 'Critical Operations Health Source Unavailable',
        failed_sources: criticalFailures,
      });
    }

    const sourcesUnavailable = [];
    if (exportsErr) {
      console.error('[reports/system-health-ops] export jobs failed:', exportsErr.message || exportsErr);
      sourcesUnavailable.push('export_storage');
    }
    if (acctConnErr) {
      console.error('[reports/system-health-ops] accounting connections failed:', acctConnErr.message || acctConnErr);
      sourcesUnavailable.push('accounting_connections');
    }
    if (acctPostsErr) {
      console.error('[reports/system-health-ops] accounting posts failed:', acctPostsErr.message || acctPostsErr);
      sourcesUnavailable.push('accounting_posts');
    }

    const report = evaluateSystemHealthOps({
      cronLogs: Array.isArray(cronLogs) ? cronLogs : [],
      checkpoints: Array.isArray(checkpoints) ? checkpoints : [],
      anchors: Array.isArray(anchors) ? anchors : [],
      ctrFilings: Array.isArray(ctrFilings) ? ctrFilings : [],
      exportJobs: Array.isArray(exportJobs) ? exportJobs : [],
      accountingConnections: Array.isArray(accountingConnections) ? accountingConnections : [],
      accountingPosts: Array.isArray(accountingPosts) ? accountingPosts : [],
      now,
      todayKey,
      sourcesUnavailable,
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        timezone: timeZone,
        business_today: todayKey,
        rows_truncated: Boolean(ctrRes.truncated || recentExportsRes.truncated || expiredUnpurgedExportsRes.truncated),
        ...report,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error /reports/system-health-ops]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'System Health Operations Unavailable' });
    }
  }
}
