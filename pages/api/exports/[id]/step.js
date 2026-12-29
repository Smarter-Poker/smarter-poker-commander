// @ts-check
/**
 * Chunked Async Export Stepping API
 * POST /api/commander/exports/[id]/step
 *
 * Advances a queued (`pending`) or `processing` export job incrementally so
 * large exports never block the initial POST /api/commander/exports request:
 *  - Auto-reaps stuck `processing` jobs older than 15 minutes (`status: 'failed'`).
 *  - Step 1 (`pending` -> `processing`): transitions job to `processing` (25%)
 *    and probes the first bounded page so `progress_pct` and `rows_processed`
 *    reflect live telemetry immediately.
 *  - Step 2 (`processing` -> `completed` | `failed`): runs the chunked export
 *    runner to completion, uploads to private storage, logs audit event, and
 *    returns `done: true` with `download_url`.
 *
 * Auth: STAFF (`guardStaff` + `denyCrossVenue` + `denyExportPermission`),
 * rate-limited (`LIMITS.write`), `Cache-Control: private, no-store`.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyExportPermission } from '../../../../src/lib/commander/exportPermissions';
import { fetchVenueBusinessContext } from '../../../../src/lib/commander/venueTimeZone';
import { READ_PAGE_SIZE } from '../../../../src/lib/commander/pagedRead';
import { purgeExpiredExportObjects } from '../../../../src/lib/commander/exportStorage';
import {
  EXPORT_STAGES,
  reapStuckExportJobs,
} from '../../../../src/lib/commander/asyncExportRunner';
import {
  EXPORT_LIST_COLUMNS,
  buildExportSourceQueryFactory,
  decorateExportRow,
  exportDateBounds,
  processExport,
} from '../index';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('exports/[id]/step');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'expired']);

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const { id } = req.query || {};
    const jobId = id !== undefined && id !== null ? String(Array.isArray(id) ? id[0] : id).trim() : '';
    if (!jobId || !UUID_RE.test(jobId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_EXPORT_ID', message: 'Valid Export UUID Required' },
      });
    }

    const sb = getSupabase();
    const { data: initialJob, error: fetchErr } = await sb
      .from('commander_export_jobs')
      .select(EXPORT_LIST_COLUMNS)
      .eq('id', jobId)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!initialJob) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Export Job Not Found' },
      });
    }

    if (denyCrossVenue(res, staff, initialJob, 'Export Job')) return;
    if (denyExportPermission(res, staff, initialJob.export_type, 'Export Job')) return;

    // Auto-reap stuck `processing` jobs older than 15 minutes for this venue.
    const reapRes = await reapStuckExportJobs(sb, initialJob.venue_id);

    // Reload target job if the reaper may have touched it.
    let job = initialJob;
    if (reapRes.reaped > 0 && reapRes.ids.includes(initialJob.id)) {
      const { data: reapedRow, error: reapedErr } = await sb
        .from('commander_export_jobs')
        .select(EXPORT_LIST_COLUMNS)
        .eq('id', jobId)
        .maybeSingle();
      if (reapedErr) throw reapedErr;
      if (reapedRow) job = reapedRow;
    }

    if (TERMINAL_STATUSES.has(String(job.status || '').toLowerCase())) {
      const safeJob = decorateExportRow(job);
      return res.status(200).json({
        success: safeJob.status !== 'failed',
        done: true,
        reaped_stuck_jobs: reapRes.reaped,
        data: { job: safeJob, export: safeJob, done: true },
        job: safeJob,
        export: safeJob,
      });
    }

    const forceComplete = req.body?.complete === true;

    // Step 1: queued (`pending`) -> `processing` (25%) with bounded first-page probe
    if (job.status === 'pending' && !forceComplete) {
      const nowIso = new Date().toISOString();
      let initialRowsProcessed = 0;
      try {
        const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, job.venue_id);
        const { fromTs, toTs } = exportDateBounds(job.date_from, job.date_to, timeZone, rolloverHour);
        const factory = buildExportSourceQueryFactory(sb, job, fromTs, toTs);
        const { data: probeRows, error: probeErr } = await factory()
          .order('id', { ascending: true })
          .limit(READ_PAGE_SIZE);
        if (!probeErr && Array.isArray(probeRows)) {
          initialRowsProcessed = probeRows.length;
        }
      } catch (/** @type {any} */ probeErr) {
        console.warn('[exports/step] initial chunk probe warning:', probeErr?.message || probeErr);
      }

      const { data: steppedJob, error: stepErr } = await sb
        .from('commander_export_jobs')
        .update({
          status: 'processing',
          progress: EXPORT_STAGES.fetching.startProgress,
          row_count: initialRowsProcessed,
          started_at: job.started_at || nowIso,
          error_message: null,
        })
        .eq('id', job.id)
        .eq('venue_id', job.venue_id)
        .select(EXPORT_LIST_COLUMNS)
        .maybeSingle();
      if (stepErr) throw stepErr;

      const safeJob = decorateExportRow(steppedJob || {
        ...job,
        status: 'processing',
        progress: EXPORT_STAGES.fetching.startProgress,
        row_count: initialRowsProcessed,
        started_at: job.started_at || nowIso,
      });

      return res.status(200).json({
        success: true,
        done: false,
        reaped_stuck_jobs: reapRes.reaped,
        data: { job: safeJob, export: safeJob, done: false },
        job: safeJob,
        export: safeJob,
      });
    }

    // Step 2: finish remaining chunks, format, upload to storage, and finalize
    await processExport(job.id, staff, req);

    try {
      await purgeExpiredExportObjects(sb, { venueId: job.venue_id, limit: 25 });
    } catch (/** @type {any} */ purgeErr) {
      console.warn('[exports/step] expired file purge skipped:', purgeErr?.message || purgeErr);
    }

    const { data: finalJob, error: finalErr } = await sb
      .from('commander_export_jobs')
      .select(EXPORT_LIST_COLUMNS)
      .eq('id', job.id)
      .maybeSingle();
    if (finalErr) throw finalErr;

    const safeJob = decorateExportRow(finalJob || job);
    const failed = safeJob.status === 'failed';

    return res.status(failed ? 500 : 200).json({
      success: !failed,
      done: true,
      reaped_stuck_jobs: reapRes.reaped,
      data: { job: safeJob, export: safeJob, done: true },
      job: safeJob,
      export: safeJob,
      ...(failed ? { error: safeJob.error_message || 'Export Processing Failed' } : {}),
    });
  } catch (/** @type {any} */ error) {
    try { reportApiError(error, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] exports/[id]/step:', error);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
