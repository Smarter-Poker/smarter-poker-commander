/**
 * Streaming Export Job Download API
 * GET /api/commander/exports/[id]/download - Stream CSV or JSON file for a completed export job
 *
 * Eliminates base64 data: URI browser size limits and keeps GET /api/commander/exports lightweight.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { logAction, AuditActions } from '../../../../src/lib/commander/audit';
import { withRateLimit } from '../../../../src/lib/commander/rateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { businessDateKey } from '../../../../src/lib/commander/businessDate';
import { fetchVenueTimeZone } from '../../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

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
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Export ID Required' });
    }

    const sb = getSupabase();
    const { data: job, error } = await sb
      .from('commander_export_jobs')
      .select('id, venue_id, export_type, format, status, file_url, expires_at, created_at')
      .eq('id', id)
      .maybeSingle();

    if (error) throw error;
    if (!job) {
      return res.status(404).json({ success: false, error: 'Export Job Not Found' });
    }

    if (denyCrossVenue(res, staff, job, 'Export Job')) return;

    if (job.expires_at) {
      const expiresMs = new Date(job.expires_at).getTime();
      if (Number.isFinite(expiresMs) && expiresMs < Date.now()) {
        return res.status(410).json({ success: false, error: 'Export Link Has Expired' });
      }
    }

    if (job.status !== 'completed' || !job.file_url) {
      return res.status(409).json({ success: false, error: 'Export Is Not Ready For Download' });
    }

    const buffer = decodeExportPayload(job.file_url);
    const isJson = String(job.format || 'csv').toLowerCase() === 'json';
    const contentType = isJson ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8';
    const ext = isJson ? 'json' : 'csv';

    const tz = await fetchVenueTimeZone(sb, job.venue_id);
    const dateSlug = businessDateKey(job.created_at ? new Date(job.created_at) : new Date(), tz) || 'export';
    const safeType = String(job.export_type || 'export').replace(/[^a-z0-9_-]/gi, '_');
    const filename = `${safeType}_${dateSlug}.${ext}`;

    await logAction(AuditActions.EXPORT_DOWNLOAD, {
      venueId: job.venue_id,
      userId: staff.user_id || staff.linked_user_id || null,
      staffId: staff.id,
      actorType: 'staff',
      targetType: 'export',
      targetId: job.id,
      metadata: { export_type: job.export_type, format: ext },
      req,
    });

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(buffer);
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Download export error:', error);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}

export default withRateLimit(handler, 'export');
