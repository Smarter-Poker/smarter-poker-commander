// @ts-check
/**
 * Dealer Down Fairness & Pro-Rata Toke-Pool Split API (P7-02)
 * GET /api/commander/dealers/toke-fairness?venue_id=&business_date=YYYY-MM-DD
 *
 * Enforces:
 *   - guardStaff + denyUnlessRole(['owner', 'manager', 'floor', 'dualrate'])
 *   - denyCrossVenue + applyRateLimit + Cache-Control: private, no-store
 *   - Keyset-paged reads (readAllPages) across commander_toke_drop_seals,
 *     commander_dealer_rotations, and commander_dealers
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { businessDateKey, businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { computeDealerTokeFairness } from '../../../src/lib/commander/dealerTokeFairness';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';

export const TOKE_FAIRNESS_ROLES = Object.freeze(['owner', 'manager', 'floor', 'dualrate']);

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/toke-fairness');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** @param {() => any} buildQuery */
function pagedQuery(buildQuery) {
  return readAllPages(buildQuery).then(
    (r) => ({ data: r.rows, error: null }),
    (error) => ({ data: null, error }),
  );
}

export default async function handler(req, res) {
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
    if (denyUnlessRole(res, staff, TOKE_FAIRNESS_ROLES, 'Dealer Toke Fairness')) return;

    const rawVenueId = req.query?.venue_id ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Dealer Toke Fairness')) return;

    const supabase = getSupabase();

    let businessDate = req.query?.business_date ? String(req.query.business_date).trim() : null;
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    if (businessDate) {
      if (!isDateKey(businessDate)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_DATE', message: 'Business Date Must Use YYYY-MM-DD Format' },
        });
      }
    } else {
      businessDate = businessDateKey(new Date(), timeZone, rolloverHour);
    }

    const dayRange = businessDayRange(businessDate, timeZone, rolloverHour);
    if (!dayRange) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DATE', message: 'Business Date Must Use YYYY-MM-DD Format' },
      });
    }

    const [sealsRes, rotationsRes, dealersRes] = await Promise.all([
      pagedQuery(() =>
        supabase
          .from('commander_toke_drop_seals')
          .select('id, venue_id, business_date, table_number, counted_amount_dollars, status, created_at')
          .eq('venue_id', venueId)
          .eq('business_date', businessDate),
      ),
      pagedQuery(() =>
        supabase
          .from('commander_dealer_rotations')
          .select('id, venue_id, dealer_id, dealer_name, table_id, table_number, game_id, rotation_date, started_at, ended_at, duration_minutes, hands_dealt, tips_reported')
          .eq('venue_id', venueId)
          .gte('started_at', dayRange.start)
          .lt('started_at', dayRange.end),
      ),
      pagedQuery(() =>
        supabase
          .from('commander_dealers')
          .select('id, venue_id, name, employee_id, is_active, current_status, skill_level')
          .eq('venue_id', venueId)
          .eq('is_active', true),
      ),
    ]);

    if (sealsRes?.error || rotationsRes?.error || dealersRes?.error) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Dealer Toke Fairness Data' },
      });
    }

    const fairness = computeDealerTokeFairness({
      rotations: sortRows(Array.isArray(rotationsRes?.data) ? rotationsRes.data : [], [['started_at', 'desc']]),
      tokeSeals: sortRows(Array.isArray(sealsRes?.data) ? sealsRes.data : [], [['created_at', 'desc']]),
      dealers: Array.isArray(dealersRes?.data) ? dealersRes.data : [],
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        business_date: businessDate,
        ...fairness,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Could Not Compute Dealer Toke Fairness' },
      });
    }
  }
}
