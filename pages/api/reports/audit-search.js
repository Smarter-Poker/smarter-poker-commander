// @ts-check
/**
 * Regulator Audit-Log Search & Signed Export API (Phase 11 - P11-11)
 * GET /api/reports/audit-search?venue_id=<id>[&category=...&staff_id=...&target_id=...&from=...&to=...&format=csv]
 *
 * Filters `commander_audit_logs` (bounded `.limit(200)`), computes a SHA-256
 * `export_sha256` digest over the result set, and supports `?format=csv` with
 * formula-injection neutralization via `csvSafe`.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { encodeSafeCsvRows } from '../../../src/lib/commander/csvSafe';
import { withApiSloTiming } from '../../../src/lib/commander/apiSloTracker';

const ALLOWED_ROLES = ['owner', 'manager'];

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/audit-search');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Compute deterministic SHA-256 digest over audit search rows.
 *
 * @param {Array<Record<string, any>>} rows
 * @returns {string}
 */
export function computeAuditExportSha256(rows) {
  const safeRows = Array.isArray(rows) ? rows : [];
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(safeRows), 'utf8')
    .digest('hex');
}

/**
 * Build formula-safe RFC 4180 CSV from audit log rows using `csvSafe`.
 *
 * @param {Array<Record<string, any>>} rows
 * @returns {string}
 */
export function buildAuditSearchCsv(rows) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const header = [
    'ID',
    'Created At',
    'Category',
    'Action',
    'Status',
    'Staff ID',
    'Actor Name',
    'Target Type',
    'Target ID',
    'Target Name',
    'Chain Seq',
    'Entry Hash',
  ];
  const body = safeRows.map((row) => [
    row?.id ?? '',
    row?.created_at ?? '',
    row?.action_category ?? '',
    row?.action ?? '',
    row?.status ?? '',
    row?.staff_id ?? '',
    row?.actor_name ?? '',
    row?.target_type ?? '',
    row?.target_id ?? '',
    row?.target_name ?? '',
    row?.chain_seq ?? '',
    row?.entry_hash ?? '',
  ]);
  return encodeSafeCsvRows([header, ...body], { lineEnding: '\n' });
}

/**
 * @param {any} req
 * @param {any} res
 */
async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, ALLOWED_ROLES, 'Audit Log Search')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Positive venue_id Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Audit Log Search')) return;

    const category = typeof req.query?.category === 'string' ? req.query.category.trim() : '';
    const staffIdFilter = typeof req.query?.staff_id === 'string' ? req.query.staff_id.trim() : '';
    const targetIdFilter = typeof req.query?.target_id === 'string' ? req.query.target_id.trim() : '';
    const fromFilter = typeof req.query?.from === 'string' ? req.query.from.trim() : '';
    const toFilter = typeof req.query?.to === 'string' ? req.query.to.trim() : '';
    const format = typeof req.query?.format === 'string' ? req.query.format.trim().toLowerCase() : 'json';

    const sb = getSupabase();
    let query = sb
      .from('commander_audit_logs')
      .select(
        'id, venue_id, staff_id, user_id, actor_type, actor_name, action, action_category, target_type, target_id, target_name, status, error_message, request_id, chain_seq, entry_hash, prev_hash, created_at'
      )
      .eq('venue_id', venueId)
      .order('created_at', { ascending: false })
      .limit(200);

    if (category) query = query.eq('action_category', category);
    if (staffIdFilter) query = query.eq('staff_id', staffIdFilter);
    if (targetIdFilter) query = query.eq('target_id', targetIdFilter);
    if (fromFilter && !Number.isNaN(Date.parse(fromFilter))) {
      query = query.gte('created_at', new Date(fromFilter).toISOString());
    }
    if (toFilter && !Number.isNaN(Date.parse(toFilter))) {
      query = query.lte('created_at', new Date(toFilter).toISOString());
    }

    const { data, error } = await query;
    if (error) throw error;

    const rows = Array.isArray(data) ? data : [];
    const exportSha256 = computeAuditExportSha256(rows);

    if (format === 'csv') {
      const csv = buildAuditSearchCsv(rows);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('X-Export-Sha256', exportSha256);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="commander-audit-export-venue-${venueId}.csv"`
      );
      return res.status(200).send(csv);
    }

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        count: rows.length,
        export_sha256: exportSha256,
        rows,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

export default withApiSloTiming('reports/audit-search', handler);
