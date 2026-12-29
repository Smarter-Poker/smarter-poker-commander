/**
 * Serialized Toke Drop-Box Seal & Two-Person Count API (P6-19)
 * GET  /api/commander/dealers/toke-seals?venue_id=...&business_date=YYYY-MM-DD
 * POST /api/commander/dealers/toke-seals
 *
 * Enforces:
 *   - guardStaff + MANAGER_ROLES + denyCrossVenue + applyRateLimit + private, no-store
 *   - Dual custody: counted_by !== verified_by (400 DUAL_CUSTODY_REQUIRED)
 *   - Unique replacement seal: removed_seal_number !== replacement_seal_number
 *   - Per-denomination breakdown validation via chipDenomMatrix
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAction } from '../../../src/lib/commander/audit';
import { businessDateKey, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { computeChipDenomMatrix } from '../../../src/lib/commander/chipDenomMatrix';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_STATUSES = new Set(['verified', 'disputed', 'settled']);

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/toke-seals');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** @param {unknown} val */
function cleanSeal(val) {
  return String(val || '').trim().slice(0, 80);
}

/**
 * @param {any} req
 * @param {any} res
 */
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Toke Drop-Box Seals')) return;

    const rawVenueId = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Toke Drop-Box Seals')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const limit = Math.max(1, Math.min(100, Math.trunc(Number(req.query?.limit) || 50)));
      const rawDate = req.query?.business_date ? String(req.query.business_date).trim() : null;
      if (rawDate && !isDateKey(rawDate)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_DATE', message: 'Business Date Must Use YYYY-MM-DD Format' },
        });
      }

      let query = supabase
        .from('commander_toke_drop_seals')
        .select('id, venue_id, business_date, table_number, removed_seal_number, replacement_seal_number, counted_amount_dollars, denomination_breakdown, counted_by, verified_by, status, notes, created_at, updated_at')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(limit);

      if (rawDate) {
        query = query.eq('business_date', rawDate);
      }

      const { data: rows, error } = await query;
      if (error) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Load Toke Drop-Box Seals' },
        });
      }

      const seals = Array.isArray(rows) ? rows : [];
      const totalCountedDollars = Math.round(
        seals.reduce((sum, r) => sum + (Number(r.counted_amount_dollars) || 0), 0) * 100,
      ) / 100;

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          seals,
          total_counted_dollars: totalCountedDollars,
        },
      });
    }

    // POST: Record serialized toke drop-box seal swap & two-person count
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const removedSeal = cleanSeal(body.removed_seal_number);
    const replacementSeal = cleanSeal(body.replacement_seal_number);

    if (!removedSeal || !replacementSeal) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'SEAL_NUMBERS_REQUIRED',
          message: 'Removed Seal Number And Replacement Seal Number Are Required',
        },
      });
    }

    if (removedSeal.toLowerCase() === replacementSeal.toLowerCase()) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'DUPLICATE_SEAL_NUMBER',
          message: 'Replacement Seal Number Must Differ From Removed Seal Number',
        },
      });
    }

    const countedBy = String(body.counted_by || staff.id || '').trim();
    const verifiedBy = String(body.verified_by || '').trim();

    if (!UUID_RE.test(countedBy) || !UUID_RE.test(verifiedBy)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_STAFF_IDS',
          message: 'Valid Counted By And Verified By Staff IDs Are Required',
        },
      });
    }

    if (countedBy.toLowerCase() === verifiedBy.toLowerCase()) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'DUAL_CUSTODY_REQUIRED',
          message: 'Second Verifier Must Be A Distinct Staff Member From Counter',
        },
      });
    }

    let tableNumber = null;
    if (body.table_number !== undefined && body.table_number !== null && body.table_number !== '') {
      const parsedTable = Number(body.table_number);
      if (!Number.isInteger(parsedTable) || parsedTable <= 0 || parsedTable > 999) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_TABLE_NUMBER', message: 'Table Number Must Be A Positive Integer' },
        });
      }
      tableNumber = parsedTable;
    }

    let denominationBreakdown = {};
    let matrixTotalDollars = null;
    if (body.denomination_breakdown !== undefined && body.denomination_breakdown !== null) {
      const hasNested =
        typeof body.denomination_breakdown === 'object'
        && !Array.isArray(body.denomination_breakdown)
        && ('chips' in body.denomination_breakdown || 'bills' in body.denomination_breakdown);
      if (hasNested) {
        const matrix = computeChipDenomMatrix(body.denomination_breakdown);
        if (!matrix.ok) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_DENOMINATION_BREAKDOWN',
              message: matrix.errors[0] || 'Invalid Denomination Breakdown',
            },
          });
        }
        denominationBreakdown = {
          chips: matrix.chips,
          bills: matrix.bills,
          chips_total_dollars: matrix.chips_total_dollars,
          bills_total_dollars: matrix.bills_total_dollars,
          grand_total_dollars: matrix.grand_total_dollars,
        };
        matrixTotalDollars = matrix.grand_total_dollars;
      } else if (typeof body.denomination_breakdown === 'object' && !Array.isArray(body.denomination_breakdown)) {
        denominationBreakdown = body.denomination_breakdown;
      } else {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_DENOMINATION_BREAKDOWN', message: 'Denomination Breakdown Must Be An Object' },
        });
      }
    }

    const rawAmount =
      body.counted_amount_dollars !== undefined && body.counted_amount_dollars !== null && body.counted_amount_dollars !== ''
        ? Number(body.counted_amount_dollars)
        : matrixTotalDollars;

    if (rawAmount === null || !Number.isFinite(rawAmount) || rawAmount < 0 || rawAmount > 10_000_000) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_COUNTED_AMOUNT', message: 'Counted Amount Dollars Must Be Non-Negative' },
      });
    }
    const countedAmountDollars = Math.round((rawAmount + Number.EPSILON) * 100) / 100;

    const status = String(body.status || 'verified').trim().toLowerCase();
    if (!VALID_STATUSES.has(status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_STATUS', message: 'Status Must Be Verified, Disputed, Or Settled' },
      });
    }

    let businessDate = body.business_date ? String(body.business_date).trim() : null;
    if (businessDate) {
      if (!isDateKey(businessDate)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_DATE', message: 'Business Date Must Use YYYY-MM-DD Format' },
        });
      }
    } else {
      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
      businessDate = businessDateKey(new Date(), timeZone, rolloverHour);
    }

    const notes = typeof body.notes === 'string' && body.notes.trim()
      ? body.notes.trim().slice(0, 500)
      : null;

    const insertRow = {
      venue_id: venueId,
      business_date: businessDate,
      table_number: tableNumber,
      removed_seal_number: removedSeal,
      replacement_seal_number: replacementSeal,
      counted_amount_dollars: countedAmountDollars,
      denomination_breakdown: denominationBreakdown,
      counted_by: countedBy,
      verified_by: verifiedBy,
      status,
      notes,
    };

    const { data: created, error: insErr } = await supabase
      .from('commander_toke_drop_seals')
      .insert(insertRow)
      .select('id, venue_id, business_date, table_number, removed_seal_number, replacement_seal_number, counted_amount_dollars, denomination_breakdown, counted_by, verified_by, status, notes, created_at, updated_at')
      .maybeSingle();

    if (insErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Record Toke Drop-Box Seal' },
      });
    }

    try {
      await logAction(
        { action: 'toke_drop_seal_recorded', category: 'dealer' },
        {
          venueId,
          staffId: staff.id || null,
          actorType: 'staff',
          targetType: 'commander_toke_drop_seals',
          targetId: created?.id || null,
          metadata: {
            business_date: businessDate,
            table_number: tableNumber,
            removed_seal_number: removedSeal,
            replacement_seal_number: replacementSeal,
            counted_amount_dollars: countedAmountDollars,
            counted_by: countedBy,
            verified_by: verifiedBy,
            status,
          },
        },
      );
    } catch {
      // Non-fatal audit failure
    }

    return res.status(201).json({
      success: true,
      data: created || insertRow,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Toke Drop-Box Seal Operation Failed' },
      });
    }
  }
}
