// @ts-check
/**
 * Streaming Export Job Download API
 * GET /api/commander/exports/[id]/download - Stream CSV or JSON file for a completed export job
 *
 * Eliminates base64 data: URI browser size limits and keeps GET /api/commander/exports lightweight.
 *
 * 2026-12-11: a job made since the move to Storage is read from the private
 * `commander-exports` bucket with the service role (storage_path) and streamed
 * to the manager after the same guards: manager session, same venue, not
 * expired, completed. The object path must sit in the job's own venue folder.
 * A job made before keeps its base64 file_url and downloads until it expires.
 */
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { withRateLimit } from '../../../../src/lib/commander/rateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { businessDateKey } from '../../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { downloadExportFile, isExportObjectPathForVenue } from '../../../../src/lib/commander/exportStorage';
import { denyExportPermission, logExportAudit } from '../../../../src/lib/commander/exportPermissions';
import { UUID_RE, isValidRouteUuid } from '../../../../src/lib/commander/uuidGuard';

export { UUID_RE };

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('exports/[id]/download');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function decodeExportPayload(fileUrl) {
  if (!fileUrl || typeof fileUrl !== 'string') return Buffer.alloc(0);
  const match = fileUrl.match(/^data:[^;]+;base64,([\s\S]*)$/);
  if (match) {
    return Buffer.from(match[1], 'base64');
  }
  return Buffer.from(fileUrl, 'utf8');
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const rawId = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id;
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id || !isValidRouteUuid(id, { allowLegacyTestStub: true })) {
      return res.status(400).json({ success: false, error: 'Valid Export UUID Required' });
    }

    const sb = getSupabase();
    const { data: job, error } = await sb
      .from('commander_export_jobs')
      .select('id, venue_id, export_type, format, status, file_url, storage_path, storage_purged_at, row_count, expires_at, created_at')
      .eq('id', id)
      .maybeSingle();

    if (error) throw error;
    if (!job) {
      return res.status(404).json({ success: false, error: 'Export Job Not Found' });
    }

    if (denyCrossVenue(res, staff, job, 'Export Job')) return;
    if (denyExportPermission(res, staff, job.export_type, 'Export Download')) return;

    if (job.expires_at) {
      const expiresMs = new Date(job.expires_at).getTime();
      if (Number.isFinite(expiresMs) && expiresMs < Date.now()) {
        return res.status(410).json({ success: false, error: 'Export Link Has Expired' });
      }
    }

    if (job.storage_purged_at) {
      return res.status(410).json({ success: false, error: 'Export Link Has Expired' });
    }

    const emptyExport = !job.storage_path && !job.file_url && Number(job.row_count) === 0;
    if (job.status !== 'completed' || (!job.storage_path && !job.file_url && !emptyExport)) {
      return res.status(409).json({ success: false, error: 'Export Is Not Ready For Download' });
    }
    if (job.storage_path && !isExportObjectPathForVenue(job.storage_path, job.venue_id)) {
      console.warn('[exports/download] storage path outside the job venue refused:', job.id);
      return res.status(409).json({ success: false, error: 'Export Is Not Ready For Download' });
    }

    // Read the stored object before anything is sent, so a missing file is a
    // clean error rather than a half-written download.
    const blob = job.storage_path ? await downloadExportFile(sb, job.storage_path) : null;
    const buffer = blob ? null : (emptyExport ? Buffer.alloc(0) : decodeExportPayload(job.file_url));
    const isJson = String(job.format || 'csv').toLowerCase() === 'json';
    const contentType = isJson ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8';
    const ext = isJson ? 'json' : 'csv';

    const { timeZone: tz, rolloverHour } = await fetchVenueBusinessContext(sb, job.venue_id);
    const dateSlug = businessDateKey(job.created_at ? new Date(job.created_at) : new Date(), tz, rolloverHour) || 'export';
    const safeType = String(job.export_type || 'export').replace(/[^a-z0-9_-]/gi, '_');
    const filename = `${safeType}_${dateSlug}.${ext}`;

    await logExportAudit(sb, {
      venueId: job.venue_id,
      staff,
      exportType: job.export_type,
      format: ext,
      rowCount: Number(job.row_count) || 0,
      action: 'export_download',
      targetType: 'export',
      targetId: String(job.id),
      req,
    });

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (blob) {
      if (Number.isFinite(blob.size)) res.setHeader('Content-Length', blob.size);
      res.status(200);
      await pipeline(Readable.fromWeb(/** @type {any} */ (blob.stream())), res);
      return undefined;
    }
    const safeBuffer = buffer || Buffer.alloc(0);
    res.setHeader('Content-Length', safeBuffer.length);
    return res.status(200).send(safeBuffer);
  } catch (/** @type {any} */ error) {
    try { reportApiError(error, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Download export error:', error);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}

export default withRateLimit(handler, 'export');
