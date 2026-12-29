// @ts-check
/**
 * Member Roster CSV Export Audit API
 * POST /api/members/export-audit
 *
 * Strictly MANAGER_ROLES (`owner`, `manager`, `admin`) + same-venue scoping (`denyCrossVenue`).
 * Records a compliance audit entry whenever an Owner or Manager exports the member roster CSV.
 */
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

const ALLOWED_FORMATS = new Set(['csv', 'json', 'xlsx']);

/** @param {unknown} raw @returns {Record<string, string | number | boolean>} */
function sanitizeFilters(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  /** @type {Record<string, string | number | boolean>} */
  const out = {};
  for (const [k, v] of Object.entries(raw).slice(0, 15)) {
    const key = String(k || '').trim().slice(0, 40);
    if (!key) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[key] = typeof v === 'string' ? v.trim().slice(0, 80) : v;
    }
  }
  return out;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Exporting Member Roster')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const parsedCount = body.row_count !== undefined && body.row_count !== null ? Number(body.row_count) : 0;
    if (!Number.isInteger(parsedCount) || parsedCount < 0 || parsedCount > 500000) {
      return res.status(400).json({ success: false, error: 'Valid Row Count Is Required' });
    }

    const formatRaw = typeof body.format === 'string' ? body.format.trim().toLowerCase() : 'csv';
    const format = ALLOWED_FORMATS.has(formatRaw) ? formatRaw : 'csv';
    const filters = sanitizeFilters(body.filters);

    await recordStaffAction({
      staff,
      req,
      category: 'compliance',
      action: 'members_csv_exported',
      targetType: 'venue',
      targetId: venueId,
      targetName: 'Member Roster Export',
      changes: { row_count: parsedCount, format, filters },
      metadata: { row_count: parsedCount, format, filters },
      message: `Member Roster Exported (${parsedCount} Rows, ${format.toUpperCase()})`,
      detail: `Exported ${parsedCount} member row(s) as ${format.toUpperCase()}`,
    });

    return res.status(200).json({
      success: true,
      data: {
        audited: true,
        action: 'members_csv_exported',
        row_count: parsedCount,
        format,
      },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] members/export-audit:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
