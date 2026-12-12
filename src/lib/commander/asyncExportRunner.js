/**
 * Async Chunked Export Runner & Role-Scoped Export Permissions (R4 Item #14)
 *
 * Streams export data collection in bounded keyset pages (<= 1,000 rows per
 * page, capped at EXPORT_ROW_LIMIT) while persisting live stage progress to
 * `commander_export_jobs`:
 *   initializing (10%) -> fetching (25%-70%) -> formatting (85%)
 *   -> uploading (95%) -> completed (100%)
 *
 * Fail-closed: any error in any stage writes `status: 'failed'` +
 * `error_message` + `completed_at` so no job is left stuck in `processing`.
 *
 * Also enforces role-scoped export permissions (blocking non-privileged roles
 * such as dealer / brush / staff from sensitive tax_w2g / tax_events /
 * audit_logs / cashier_ledger / cash_transactions exports while preserving
 * manager / owner / gm / admin access) and writes audit records to
 * `commander_audit_logs`.
 *
 * Pure zero-server-import module so both API routes and /commander/exports UI
 * share the exact same stage labels and role-permission rules.
 */
import { READ_PAGE_SIZE, EXPORT_ROW_LIMIT, sortRows } from './pagedRead';
import {
  OPERATIONAL_EXPORT_ROLES,
  COMPLIANCE_EXPORT_ROLES,
  EXPORT_ROLE_POLICY,
  assertExportPermission,
  normalizeExportType,
  requiredRolesForExport,
} from './exportPermissions';

// Re-export single-source-of-truth role lists from exportPermissions.js (no duplicate map)
export const PRIVILEGED_EXPORT_ROLES = COMPLIANCE_EXPORT_ROLES;
export const STANDARD_EXPORT_ROLES = OPERATIONAL_EXPORT_ROLES;
export const STUCK_EXPORT_MAX_AGE_MS = 15 * 60 * 1000; // 15 minutes

export const SENSITIVE_EXPORT_TYPES = Object.freeze(
  Object.entries(EXPORT_ROLE_POLICY)
    .filter(([, roles]) => !roles.includes('floor'))
    .map(([key]) => key)
);

export const EXPORT_STAGES = Object.freeze({
  initializing: Object.freeze({ stage: 'initializing', progress: 10, label: 'Initializing Export' }),
  fetching: Object.freeze({ stage: 'fetching', startProgress: 25, endProgress: 70, label: 'Fetching Records' }),
  formatting: Object.freeze({ stage: 'formatting', progress: 85, label: 'Formatting File' }),
  uploading: Object.freeze({ stage: 'uploading', progress: 95, label: 'Uploading To Storage' }),
  completed: Object.freeze({ stage: 'completed', progress: 100, label: 'Completed' }),
  failed: Object.freeze({ stage: 'failed', progress: 0, label: 'Failed' }),
});

function clampProgress(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function utf8ByteLength(text) {
  const str = String(text ?? '');
  if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') {
    return Buffer.byteLength(str, 'utf8');
  }
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length;
  }
  return str.length;
}

/** True when `exportType` requires privileged financial/compliance roles (blocks floor). */
export function isSensitiveExportType(exportType) {
  const roles = requiredRolesForExport(exportType);
  return !roles.includes('floor');
}

/**
 * Pure role-scoped export permission rule delegating to `exportPermissions.js`
 * as the single source of truth.
 */
export function canRoleExportType(role, exportType) {
  return assertExportPermission({ role }, exportType).allowed;
}

/** Structured permission verdict for API routes and UI banners. */
export function evaluateExportPermission(staff, exportType) {
  const check = assertExportPermission(staff, exportType);
  const sensitive = isSensitiveExportType(check.exportType);
  if (check.allowed) {
    return { allowed: true, role: check.role, export_type: check.exportType, sensitive };
  }
  return {
    allowed: false,
    code: 'EXPORT_PERMISSION_DENIED',
    role: check.role || 'unknown',
    export_type: check.exportType,
    sensitive,
    required_roles: check.requiredRoles,
    error: sensitive
      ? 'Manager Or Owner Role Required To Export Sensitive Financial, Tax, Or Audit Datasets'
      : 'Your Role Does Not Have Permission To Export This Dataset',
  };
}

/**
 * Auto-reap any `processing` export jobs for `venueId` whose `started_at` is
 * older than `maxAgeMs` (default 15 minutes), marking them `status: 'failed'`
 * so no job remains stuck forever after a serverless timeout or crash.
 */
export async function reapStuckExportJobs(
  sb,
  venueId,
  { now = new Date(), maxAgeMs = STUCK_EXPORT_MAX_AGE_MS } = {}
) {
  if (!sb || typeof sb.from !== 'function') return { reaped: 0, ids: [] };
  const nowDate = now instanceof Date ? now : new Date(now);
  const cutoffIso = new Date(nowDate.getTime() - maxAgeMs).toISOString();
  const nowIso = nowDate.toISOString();

  const updatePayload = {
    status: 'failed',
    completed_at: nowIso,
    error_message: 'Export Job Timed Out After 15 Minutes',
  };

  let query = sb
    .from('commander_export_jobs')
    .update(updatePayload)
    .eq('status', 'processing')
    .lt('started_at', cutoffIso);

  if (venueId !== undefined && venueId !== null) {
    query = query.eq('venue_id', venueId);
  }
  const { data, error } = await query.select('id');
  if (error) {
    console.warn('[asyncExportRunner] Stuck export reaper warning:', error.message || error);
    return { reaped: 0, ids: [], error };
  }

  // Also reap legacy/corrupt `processing` rows with NULL started_at whose created_at exceeded cutoff.
  let nullStartQuery = sb
    .from('commander_export_jobs')
    .update(updatePayload)
    .eq('status', 'processing')
    .is('started_at', null)
    .lt('created_at', cutoffIso);
  if (venueId !== undefined && venueId !== null) {
    nullStartQuery = nullStartQuery.eq('venue_id', venueId);
  }
  const { data: nullStartData, error: nullStartErr } = await nullStartQuery.select('id');
  if (nullStartErr) {
    console.warn('[asyncExportRunner] Stuck export null-start reaper warning:', nullStartErr.message || nullStartErr);
  }

  const ids = [
    ...(Array.isArray(data) ? data : []),
    ...(Array.isArray(nullStartData) ? nullStartData : []),
  ]
    .map((r) => r?.id)
    .filter(Boolean);
  return { reaped: ids.length, ids };
}

/** Derive the UI stage key and Title Case label from `(status, progress)`. */
export function exportStageForProgress(status, progress = 0) {
  const st = String(status || 'pending').trim().toLowerCase();
  const pct = clampProgress(progress);
  if (st === 'completed') return { stage: 'completed', label: 'Completed', progress: 100 };
  if (st === 'failed') return { stage: 'failed', label: 'Failed', progress: pct };
  if (st === 'expired') return { stage: 'expired', label: 'Expired', progress: 100 };
  if (st === 'pending' || st === 'queued') return { stage: 'initializing', label: 'Initializing Export', progress: pct };
  if (pct < 25) return { stage: 'initializing', label: 'Initializing Export', progress: pct };
  if (pct < 80) return { stage: 'fetching', label: 'Fetching Records', progress: pct };
  if (pct < 90) return { stage: 'formatting', label: 'Formatting File', progress: pct };
  return { stage: 'uploading', label: 'Uploading To Storage', progress: pct };
}

/** Map chunk count during fetching stage smoothly across [25, 70]. */
export function computeFetchChunkProgress(pagesCompleted, { start = 25, end = 70 } = {}) {
  const pages = Math.max(0, Number(pagesCompleted) || 0);
  if (pages === 0) return start;
  const span = Math.max(0, end - start);
  const ratio = 1 - 1 / (1 + pages * 0.65);
  return Math.min(end, Math.max(start, Math.round(start + span * ratio)));
}

/**
 * Wrap a Supabase query factory passed to `readAllPages` so every completed
 * 1,000-row page fires `onChunk` (for live job progress updates) before the
 * page resolves.
 */
export function trackPageQuery(buildQuery, onChunk) {
  let pageIndex = 0;
  let totalRows = 0;
  return () => {
    const q = buildQuery();
    if (!q || typeof q.limit !== 'function' || typeof onChunk !== 'function') return q;
    const origLimit = q.limit.bind(q);
    q.limit = (...args) => {
      const limited = origLimit(...args);
      return {
        then(resolve, reject) {
          return Promise.resolve(limited).then(async (res) => {
            if (!res?.error) {
              pageIndex += 1;
              const chunkSize = Array.isArray(res?.data) ? res.data.length : 0;
              totalRows += chunkSize;
              await onChunk({ pageIndex, chunkSize, rowsFetched: totalRows });
            }
            return res;
          }).then(resolve, reject);
        },
      };
    };
    return q;
  };
}

/**
 * Bounded keyset pagination reader that notifies `onChunk` after every page.
 * Guarantees each PostgREST request asks for at most `READ_PAGE_SIZE` (1,000) rows.
 */
export async function readChunkedPages(
  buildQuery,
  {
    keyColumn = 'id',
    pageSize = READ_PAGE_SIZE,
    maxRows = EXPORT_ROW_LIMIT,
    onChunk = null,
  } = {}
) {
  if (typeof buildQuery !== 'function') {
    throw new Error('readChunkedPages: buildQuery must be a function');
  }
  const size = Math.min(READ_PAGE_SIZE, Math.max(1, Math.floor(Number(pageSize) || READ_PAGE_SIZE)));
  const ceiling = Number.isFinite(Number(maxRows)) && Number(maxRows) > 0
    ? Math.floor(Number(maxRows))
    : Infinity;

  const rows = [];
  let lastKey = null;
  let pages = 0;

  for (;;) {
    let query = buildQuery();
    if (lastKey !== null) query = query.gt(keyColumn, lastKey);
    const { data, error } = await query.order(keyColumn, { ascending: true }).limit(size);
    if (error) throw error;

    pages += 1;
    const page = Array.isArray(data) ? data : [];
    let truncated = false;
    for (const row of page) {
      if (rows.length >= ceiling) {
        truncated = true;
        break;
      }
      rows.push(row);
    }

    if (typeof onChunk === 'function') {
      await onChunk({ pageIndex: pages, chunkSize: page.length, rowsFetched: rows.length, truncated });
    }

    if (truncated) return { rows, truncated: true, pages };
    if (page.length < size) return { rows, truncated: false, pages };

    const key = page[page.length - 1]?.[keyColumn];
    if (key === null || key === undefined) {
      throw new Error(`readChunkedPages: a row has no ${keyColumn}`);
    }
    if (lastKey !== null && String(key) === String(lastKey)) {
      throw new Error('readChunkedPages: the page did not advance');
    }
    lastKey = key;
  }
}

/**
 * Write an export audit record to `commander_audit_logs` via the provided
 * `auditLog` helper or directly with the service-role client. Never falls
 * back `user_id` to `staff.id`.
 */
export async function writeExportAuditRecord({
  sb = null,
  auditLog = null,
  onWriteResult = null,
  action = 'export_request',
  status = 'success',
  venueId,
  staff = null,
  exportId = null,
  exportType = null,
  format = null,
  metadata = {},
  errorMessage = null,
  req = null,
} = {}) {
  const userId = staff?.user_id || staff?.linked_user_id || null;
  const staffId = staff?.id || null;
  const actorName = staff?.display_name || staff?.name || null;
  const mergedMeta = {
    export_type: exportType || null,
    format: format || null,
    actor_role: staff?.role || null,
    ...metadata,
  };

  if (typeof auditLog === 'function') {
    try {
      await auditLog(
        { action, category: 'export' },
        {
          venueId,
          userId,
          staffId,
          actorType: 'staff',
          actorName,
          targetType: 'export',
          targetId: exportId,
          metadata: mergedMeta,
          status,
          errorMessage,
          req,
        }
      );
      return true;
    } catch (err) {
      console.warn('[asyncExportRunner] auditLog helper failed:', err?.message || err);
    }
  }

  if (!sb || typeof sb.from !== 'function') return false;
  try {
    const res = await sb.from('commander_audit_logs').insert({
      venue_id: venueId ?? null,
      user_id: userId,
      staff_id: staffId,
      actor_type: 'staff',
      actor_name: actorName,
      action,
      action_category: 'export',
      target_type: 'export',
      target_id: exportId ? String(exportId) : null,
      metadata: mergedMeta,
      status: status === 'failure' ? 'failure' : status === 'warning' ? 'warning' : 'success',
      error_message: errorMessage ? String(errorMessage).slice(0, 500) : null,
    });
    if (typeof onWriteResult === 'function') {
      onWriteResult(res, 'asyncExportRunner:commander_audit_logs.insert');
    } else if (res?.error) {
      console.warn('[asyncExportRunner] audit insert failed:', res.error.message || res.error);
    }
    return !res?.error;
  } catch (err) {
    console.warn('[asyncExportRunner] audit insert threw:', err?.message || err);
    return false;
  }
}

/**
 * Run a chunked, bounded export job with live stage progress persistence and
 * fail-closed error handling.
 */
export async function runChunkedExport({
  sb,
  exportId,
  staff = null,
  buildSourceQuery = null,
  buildSecondaryQuery = null,
  readPrimary = null,
  readSecondary = null,
  mergeRows = null,
  orderColumn = 'created_at',
  resolveOrderColumn = null,
  formatContent,
  uploadFile,
  pageSize = READ_PAGE_SIZE,
  maxRows = EXPORT_ROW_LIMIT,
  onProgress = null,
  onWriteResult = null,
  onError = null,
  auditLog = null,
  req = null,
} = {}) {
  let lastProgress = 0;
  let loadedJob = null;

  const updateJob = async (patch) => {
    if (typeof patch.progress === 'number') {
      lastProgress = clampProgress(patch.progress);
    }
    const res = await sb
      .from('commander_export_jobs')
      .update(patch)
      .eq('id', exportId);
    if (typeof onWriteResult === 'function') {
      onWriteResult(res, 'asyncExportRunner:commander_export_jobs.update');
    } else if (res?.error) {
      console.warn('[asyncExportRunner] job update failed:', res.error.message || res.error);
    }
    if (typeof onProgress === 'function') {
      const st = patch.status || 'processing';
      const pct = typeof patch.progress === 'number' ? patch.progress : lastProgress;
      onProgress({
        export_id: exportId,
        ...patch,
        ...exportStageForProgress(st, pct),
      });
    }
    return res;
  };

  try {
    // ── Stage 1: Initializing (10%) ──
    await updateJob({
      status: 'processing',
      progress: EXPORT_STAGES.initializing.progress,
      started_at: new Date().toISOString(),
      error_message: null,
    });

    const { data: job, error: jobErr } = await sb
      .from('commander_export_jobs')
      .select('*')
      .eq('id', exportId)
      .maybeSingle();
    if (jobErr) throw jobErr;
    if (!job) {
      return { ok: false, not_found: true, export_id: exportId };
    }
    loadedJob = job;

    // Defense-in-depth role check inside the runner as well as the API route
    if (staff) {
      const perm = evaluateExportPermission(staff, job.export_type);
      if (!perm.allowed) {
        await updateJob({
          status: 'failed',
          completed_at: new Date().toISOString(),
          error_message: perm.error,
        });
        await writeExportAuditRecord({
          sb,
          auditLog,
          onWriteResult,
          action: 'export_permission_denied',
          status: 'failure',
          venueId: job.venue_id,
          staff,
          exportId: job.id,
          exportType: job.export_type,
          format: job.format,
          errorMessage: perm.error,
          req,
        });
        return {
          ok: false,
          forbidden: true,
          code: perm.code,
          status: 'failed',
          export_id: exportId,
          error_message: perm.error,
        };
      }
    }

    const activeOrderColumn = typeof resolveOrderColumn === 'function'
      ? resolveOrderColumn(job)
      : orderColumn;
    if (!activeOrderColumn) {
      throw new Error(`Unsupported Export Type: ${job.export_type}`);
    }

    // ── Stage 2: Fetching (25% -> 70%) ──
    await updateJob({
      status: 'processing',
      progress: EXPORT_STAGES.fetching.startProgress,
      row_count: 0,
    });

    const hasSecondary = typeof readSecondary === 'function' || typeof buildSecondaryQuery === 'function';
    const primaryRange = hasSecondary ? { start: 25, end: 55 } : { start: 25, end: 70 };
    const onPrimaryChunk = async ({ pageIndex, rowsFetched }) => {
      const pct = computeFetchChunkProgress(pageIndex, primaryRange);
      await updateJob({
        status: 'processing',
        progress: pct,
        row_count: rowsFetched,
      });
    };

    const primary = typeof readPrimary === 'function'
      ? await readPrimary(job, onPrimaryChunk)
      : await readChunkedPages(await buildSourceQuery(job), {
          pageSize,
          maxRows,
          onChunk: onPrimaryChunk,
        });

    let data = sortRows(primary.rows, [[activeOrderColumn, 'desc'], ['id', 'desc']]);
    let rowLimitReached = primary.truncated;

    if (hasSecondary) {
      const onSecondaryChunk = async ({ pageIndex, rowsFetched }) => {
        const pct = computeFetchChunkProgress(pageIndex, { start: 55, end: 70 });
        await updateJob({
          status: 'processing',
          progress: pct,
          row_count: data.length + rowsFetched,
        });
      };

      const secondary = typeof readSecondary === 'function'
        ? await readSecondary(job, onSecondaryChunk)
        : await (async () => {
            const secondaryQueryFactory = await buildSecondaryQuery(job);
            if (typeof secondaryQueryFactory !== 'function') return null;
            return readChunkedPages(secondaryQueryFactory, {
              pageSize,
              maxRows,
              onChunk: onSecondaryChunk,
            });
          })();

      if (secondary && Array.isArray(secondary.rows)) {
        data = typeof mergeRows === 'function'
          ? mergeRows(data, secondary.rows, job)
          : [...data, ...secondary.rows];
        rowLimitReached = rowLimitReached || secondary.truncated;
        if (data.length > maxRows) {
          data = data.slice(0, maxRows);
          rowLimitReached = true;
        }
      }
    }

    if (lastProgress < EXPORT_STAGES.fetching.endProgress) {
      await updateJob({
        status: 'processing',
        progress: EXPORT_STAGES.fetching.endProgress,
        row_count: data.length,
      });
    }

    // ── Stage 3: Formatting (85%) ──
    await updateJob({
      status: 'processing',
      progress: EXPORT_STAGES.formatting.progress,
      row_count: data.length,
    });

    const fileContent = formatContent(data, job);
    const fileBytes = utf8ByteLength(fileContent);

    // ── Stage 4: Uploading (95%) ──
    await updateJob({
      status: 'processing',
      progress: EXPORT_STAGES.uploading.progress,
      row_count: data.length,
      file_size: fileBytes,
    });

    const storagePath = fileBytes > 0
      ? await uploadFile(sb, {
          venueId: job.venue_id,
          jobId: job.id,
          format: job.format,
          content: fileContent,
        })
      : null;

    // ── Stage 5: Completed (100%) ──
    const completedAt = new Date().toISOString();
    await updateJob({
      status: 'completed',
      completed_at: completedAt,
      file_url: null,
      storage_path: storagePath,
      row_limit_reached: rowLimitReached,
      file_size: fileBytes,
      row_count: data.length,
      progress: EXPORT_STAGES.completed.progress,
      error_message: null,
    });

    if (staff || auditLog) {
      await writeExportAuditRecord({
        sb,
        auditLog,
        onWriteResult,
        action: 'export_completed',
        status: 'success',
        venueId: job.venue_id,
        staff,
        exportId: job.id,
        exportType: job.export_type,
        format: job.format,
        metadata: {
          row_count: data.length,
          file_size: fileBytes,
          row_limit_reached: rowLimitReached,
          pages_fetched: primary.pages,
        },
        req,
      });
    }

    return {
      ok: true,
      export_id: exportId,
      status: 'completed',
      progress: 100,
      row_count: data.length,
      file_size: fileBytes,
      storage_path: storagePath,
      row_limit_reached: rowLimitReached,
      completed_at: completedAt,
    };
  } catch (error) {
    if (typeof onError === 'function') {
      try { onError(error); } catch { /* non-fatal */ }
    }
    const message = String(error?.message || 'Export Processing Failed').slice(0, 500);
    const failedAt = new Date().toISOString();
    try {
      await updateJob({
        status: 'failed',
        completed_at: failedAt,
        error_message: message,
      });
    } catch (updateErr) {
      console.warn('[asyncExportRunner] failed-status update threw:', updateErr?.message || updateErr);
    }

    if (loadedJob && (staff || auditLog)) {
      await writeExportAuditRecord({
        sb,
        auditLog,
        onWriteResult,
        action: 'export_failed',
        status: 'failure',
        venueId: loadedJob.venue_id,
        staff,
        exportId: loadedJob.id,
        exportType: loadedJob.export_type,
        format: loadedJob.format,
        errorMessage: message,
        req,
      });
    }

    return {
      ok: false,
      export_id: exportId,
      status: 'failed',
      progress: lastProgress,
      error_message: message,
      completed_at: failedAt,
    };
  }
}
