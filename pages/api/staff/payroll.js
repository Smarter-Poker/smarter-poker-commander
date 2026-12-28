/**
 * Staff Payroll & Dealer Toke Sign-Off Summary API (P4-15)
 * GET /api/commander/staff/payroll?venue_id=...&start_date=YYYY-MM-DD&end_date=YYYY-MM-DD[&format=json|gusto|adp|paychex]
 *
 * Enriches per-staff payroll rows with aggregated `commander_dealer_toke_settlements`:
 *   - `toke_gross_cents`
 *   - `declared_tips_cents`
 *   - `acknowledged_tips_cents`
 *   - `unacknowledged_toke_count`
 * Gracefully defaults to `0` when `commander_dealer_toke_settlements` is absent in older unit-test mocks.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { addDaysToKey, businessDateKey, isDateKey, zonedTimeToDate } from '../../../src/lib/commander/businessDate';
import {
  SUPPORTED_PAYROLL_FORMATS,
  aggregateVenuePayroll,
  formatPayrollCsv,
} from '../exports/payroll';

export { SUPPORTED_PAYROLL_FORMATS, aggregateVenuePayroll, formatPayrollCsv };

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('staff/payroll');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function safeTableQuery(fn) {
  return Promise.resolve()
    .then(() => fn())
    .then((r) => (r && typeof r === 'object' ? r : { data: [], error: null }))
    .catch(() => ({ data: [], error: null }));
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
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Staff Payroll Summary')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Staff Payroll Summary')) return;

    const format = String(req.query?.format || 'json').trim().toLowerCase();
    if (!SUPPORTED_PAYROLL_FORMATS.includes(format)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_FORMAT', message: 'Format Must Be Gusto, ADP, Paychex, Or JSON' },
      });
    }

    const sb = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const todayStr = businessDateKey(new Date(), timeZone, rolloverHour) || '2026-12-28';
    const fourteenAgoStr = addDaysToKey(todayStr, -13) || todayStr;
    const startDate = req.query?.start_date ? String(req.query.start_date).trim() : fourteenAgoStr;
    const endDate = req.query?.end_date ? String(req.query.end_date).trim() : todayStr;

    if (!isDateKey(startDate) || !isDateKey(endDate) || startDate > endDate) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DATE_RANGE', message: 'Valid start_date And end_date (YYYY-MM-DD) Required' },
      });
    }

    const startDt = zonedTimeToDate(startDate, timeZone, rolloverHour, 0);
    const nextDayKey = addDaysToKey(endDate, 1) || endDate;
    const endExclusiveDt = zonedTimeToDate(nextDayKey, timeZone, rolloverHour, 0);
    const startIso = startDt ? startDt.toISOString() : new Date(0).toISOString();
    const endExclusiveIso = endExclusiveDt ? endExclusiveDt.toISOString() : new Date().toISOString();

    const [staffRes, dealersRes, clockRes, rotRes, tokeRes] = await Promise.all([
      sb
        .from('commander_staff')
        .select('id, venue_id, display_name, role, email, hourly_rate_cents, dual_rate_floor_cents, is_active')
        .eq('venue_id', venueId)
        .limit(500),
      safeTableQuery(() =>
        sb
          .from('commander_dealers')
          .select('id, venue_id, employee_id, user_id, name, is_active')
          .eq('venue_id', venueId)
          .limit(500),
      ),
      safeTableQuery(() =>
        sb
          .from('commander_time_clock')
          .select('id, venue_id, staff_id, clock_in, clock_out, break_minutes, hours_worked')
          .eq('venue_id', venueId)
          .gte('clock_in', startIso)
          .lt('clock_in', endExclusiveIso)
          .limit(1000),
      ),
      safeTableQuery(() =>
        sb
          .from('commander_dealer_rotations')
          .select('id, venue_id, dealer_id, dealer_name, started_at, ended_at, duration_minutes, hands_dealt, tips_reported')
          .eq('venue_id', venueId)
          .gte('started_at', startIso)
          .lt('started_at', endExclusiveIso)
          .limit(1000),
      ),
      safeTableQuery(() => {
        const q = sb
          .from('commander_dealer_toke_settlements')
          .select('id, venue_id, business_date, settlement_type, dealer_id, staff_id, dealer_name, downs_dealt, gross_amount_cents, declared_tips_cents, payment_method, dealer_acknowledged_at, dealer_acknowledged_by, dealer_ack_method');
        if (!q || typeof q.eq !== 'function') return { data: [], error: null };
        return q
          .eq('venue_id', venueId)
          .gte('business_date', startDate)
          .lte('business_date', endDate)
          .limit(1000);
      }),
    ]);

    if (staffRes?.error) throw staffRes.error;

    const employees = aggregateVenuePayroll({
      staffRows: staffRes?.data || [],
      dealerRows: dealersRes?.data || [],
      clockRows: clockRes?.data || [],
      rotationRows: rotRes?.data || [],
      tokeRows: tokeRes?.data || [],
    });

    if (format !== 'json') {
      const csv = formatPayrollCsv(employees, format, { venueId, endDate });
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="commander-payroll-${format}-${venueId}-${startDate}-to-${endDate}.csv"`,
      );
      return res.status(200).send(`\uFEFF${csv}`);
    }

    const totals = employees.reduce(
      (acc, emp) => {
        acc.toke_gross_cents += Number(emp.toke_gross_cents) || 0;
        acc.declared_tips_cents += Number(emp.declared_tips_cents) || 0;
        acc.acknowledged_tips_cents += Number(emp.acknowledged_tips_cents) || 0;
        acc.unacknowledged_toke_count += Number(emp.unacknowledged_toke_count) || 0;
        return acc;
      },
      {
        toke_gross_cents: 0,
        declared_tips_cents: 0,
        acknowledged_tips_cents: 0,
        unacknowledged_toke_count: 0,
      },
    );

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        start_date: startDate,
        end_date: endDate,
        employee_count: employees.length,
        totals,
        employees,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[staff/payroll] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
