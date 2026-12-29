// @ts-check
/**
 * IRS Form 8027 & GITCA Dealer Toke Reporting API (P5-14)
 * GET /api/commander/tax/form-8027
 *
 * Security: `guardStaff` + `MANAGER_ROLES` + `denyCrossVenue` + `applyRateLimit(LIMITS.read)`.
 * Computes gross receipts, charged/pooled dealer tokes, 8% allocation threshold,
 * GITCA allocated hours & effective hourly rate per dealer, with JSON or CSV export.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { logAudit } from '../../../src/lib/commander/audit';
import { csvSafeCell } from '../../../src/lib/commander/csvSafe';
import {
  generateForm8027TokeReport,
  formatForm8027Csv,
} from '../../../src/lib/commander/irsIrisGenerator';

export { csvSafeCell };

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tax/form-8027');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * @param {string} dateKey
 * @param {boolean} [endOfDay]
 */
function isoDayBound(dateKey, endOfDay = false) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
  if (!m) return new Date().toISOString();
  const [, y, mo, d] = m.map(Number);
  return endOfDay
    ? new Date(Date.UTC(y, mo - 1, d, 23, 59, 59, 999)).toISOString()
    : new Date(Date.UTC(y, mo - 1, d, 0, 0, 0, 0)).toISOString();
}

/**
 * @param {any} req
 * @param {any} res
 */
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Is Supported For Form 8027 Report' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'IRS Form 8027 / GITCA Report')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'IRS Form 8027 / GITCA Report')) return;

    const year = parseInt(req.query?.year, 10) || new Date().getFullYear();
    const periodStart = String(req.query?.start_date || `${year}-01-01`).slice(0, 10);
    const periodEnd = String(req.query?.end_date || `${year}-12-31`).slice(0, 10);
    const grossReceipts = Number(req.query?.gross_receipts || 0);
    const gitcaHourlyRateUsd = req.query?.gitca_rate ? Number(req.query.gitca_rate) : null;
    const format = String(req.query?.format || 'json').trim().toLowerCase();

    const supabase = getSupabase();

    const [settlementsPages, rotationsPages, venueRes, settingsRes] = await Promise.all([
      readAllPages(
        () => supabase
          .from('commander_dealer_toke_settlements')
          .select('id, venue_id, dealer_id, staff_id, dealer_name, business_date, gross_amount_cents, declared_tips_cents, downs_dealt, settlement_type, payment_method')
          .eq('venue_id', venueId)
          .gte('business_date', periodStart)
          .lte('business_date', periodEnd),
        { maxRows: 50000 },
      ),
      readAllPages(
        () => supabase
          .from('commander_dealer_rotations')
          .select('id, venue_id, dealer_id, dealer_name, started_at, ended_at')
          .eq('venue_id', venueId)
          .gte('started_at', isoDayBound(periodStart, false))
          .lte('started_at', isoDayBound(periodEnd, true)),
        { maxRows: 50000 },
      ),
      supabase
        .from('poker_venues')
        .select('id, name')
        .eq('id', venueId)
        .maybeSingle(),
      supabase
        .from('commander_venue_settings')
        .select('venue_id, desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
    ]);

    const settlements = Array.isArray(settlementsPages?.rows)
      ? settlementsPages.rows
      : (Array.isArray(settlementsPages) ? /** @type {Array<Record<string, any>>} */ (settlementsPages) : []);
    const rotations = Array.isArray(rotationsPages?.rows)
      ? rotationsPages.rows
      : (Array.isArray(rotationsPages) ? /** @type {Array<Record<string, any>>} */ (rotationsPages) : []);

    const report = generateForm8027TokeReport({
      venue: {
        id: venueId,
        name: venueRes?.data?.name || 'Poker Room',
        ein: settingsRes?.data?.desk_customization?.ein || null,
      },
      periodStart,
      periodEnd,
      grossReceipts,
      settlements,
      rotations,
      gitcaHourlyRateUsd,
    });

    if (format === 'csv') {
      await logAudit({
        venueId,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'export_irs_form_8027_csv',
        actionCategory: 'export',
        targetType: 'commander_dealer_toke_settlements',
        targetId: `${periodStart}..${periodEnd}`,
        changes: {
          format: 'csv',
          period_start: periodStart,
          period_end: periodEnd,
          dealer_count: report.dealerCount,
        },
        req,
      });
      const csv = formatForm8027Csv(report);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="form-8027-gitca-${venueId}-${periodStart}-to-${periodEnd}.csv"`);
      return res.status(200).send(csv);
    }

    return res.status(200).json({
      success: true,
      data: report,
    });
  } catch (err) {
    reportApiError(err, req);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Could Not Generate Form 8027 / GITCA Report' },
    });
  }
}
