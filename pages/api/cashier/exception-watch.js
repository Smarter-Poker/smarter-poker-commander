/**
 * Cage Exceptions API (2026-12-22)
 * GET /api/commander/cashier/exception-watch?venue_id=X&date=YYYY-MM-DD|today
 *
 * Per member of staff, one business day's voids, voids of their own sales,
 * reversed buy-ins, refunds, quick voids, voids after the day ended and manual
 * cash-outs, compared with their own previous 28 business days
 * (src/lib/commander/cageExceptionWatch.js). Read-only.
 *
 * Auth: manager, owner or admin of the venue (guardStaff + MANAGER_ROLES), the
 * venue taken from the verified staff session; another venue_id is refused.
 * A failed read answers 503 with READ_FAILED, never an empty list: "no
 * exceptions" must only ever mean the ledger was read and nothing stood out.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readCageExceptionWatch } from '../../../src/lib/commander/cageExceptionWatchRead';

export const READ_FAILED_MESSAGE = 'Cage Exceptions Could Not Be Read. Try Again';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('cashier/exception-watch'));
  }
  return _supabase;
}

const first = (v) => (Array.isArray(v) ? v[0] : v);
const refuse = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return undefined;
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return refuse(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
    }
    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Cage Exceptions')) return undefined;

    const venueId = Number(first(req.query?.venue_id) || staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) return refuse(res, 400, 'VALIDATION_ERROR', 'Venue ID Required');
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Cage Exceptions')) return undefined;

    const rawDate = String(first(req.query?.date) || 'today').trim();
    if (rawDate.toLowerCase() !== 'today' && !isDateKey(rawDate)) {
      return refuse(res, 400, 'VALIDATION_ERROR', 'Date Must Be YYYY-MM-DD Or Today');
    }

    let watch;
    let today;
    try {
      const db = getSupabase();
      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(db, venueId);
      today = businessDateKey(new Date(), timeZone, rolloverHour);
      const dayKey = isDateKey(rawDate) ? rawDate : today;
      if (dayKey > today) return refuse(res, 400, 'VALIDATION_ERROR', 'That Business Day Has Not Started');
      watch = await readCageExceptionWatch(db, venueId, dayKey, { timeZone, rolloverHour });
      watch.time_zone = timeZone;
    } catch (err) {
      console.error('[cashier/exception-watch] read failed', err?.message || err);
      return refuse(res, 503, 'READ_FAILED', READ_FAILED_MESSAGE);
    }
    return res.status(200).json({
      success: true,
      data: { ...watch, venue_id: venueId, today, sandbox_excluded: Boolean(watch.sandbox_excluded) },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* the answer below still goes out */ }
    console.error('[cashier/exception-watch]', err?.message || err);
    if (!res.headersSent) return refuse(res, 500, 'SERVER_ERROR', 'Internal Server Error');
    return undefined;
  }
}
