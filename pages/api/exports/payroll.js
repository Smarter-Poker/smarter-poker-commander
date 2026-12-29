// @ts-check
/**
 * Unified Dealer & Dual-Rate Supervisor Payroll Export API (P2-24)
 * GET /api/commander/exports/payroll?venue_id=X&start_date=YYYY-MM-DD&end_date=YYYY-MM-DD&format=gusto|adp|paychex|json
 *
 * Aggregates:
 *   - `commander_staff` (`hourly_rate_cents`, `dual_rate_floor_cents`, `role`, `display_name`)
 *   - `commander_time_clock` (shift hours net of unpaid breaks)
 *   - `commander_dealer_rotations` + `commander_dealers` (downs dealt & dealing hours vs floor hours for `dualrate`)
 *   - `commander_dealer_toke_settlements` (settled toke-pool payouts & IRS Form 4070 declared tips)
 *
 * Protects every CSV cell against spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { businessDateKey, addDaysToKey, zonedTimeToDate } from '../../../src/lib/commander/businessDate';
import { guardStaff } from '../../../src/lib/commander/auth';
import { MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { csvSafeCell as escapeCsvCell } from '../../../src/lib/commander/csvSafe';
import { isDateKey } from '../../../src/lib/commander/businessDate';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { logAudit } from '../../../src/lib/commander/audit';

export const SUPPORTED_PAYROLL_FORMATS = Object.freeze(['gusto', 'adp', 'paychex', 'json']);

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('exports/payroll');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function round2(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function splitFirstLastName(fullName) {
  const clean = String(fullName || 'Staff Member').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { firstName: parts[0] || 'Staff', lastName: 'Member' };
  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(' '),
  };
}

/**
 * Pure payroll aggregator joining staff rates, time clock, dealer rotations, and toke settlements.
 */
export function aggregateVenuePayroll({
  staffRows = [],
  dealerRows = [],
  clockRows = [],
  rotationRows = [],
  tokeRows = [],
} = {}) {
  const byStaffId = new Map();
  const staffIdByDealerId = new Map();
  const staffIdByName = new Map();

  for (const s of Array.isArray(staffRows) ? staffRows : []) {
    if (!s?.id) continue;
    const key = String(s.id);
    const name = String(s.display_name || 'Staff Member').trim();
    byStaffId.set(key, {
      staff_id: key,
      display_name: name,
      role: String(s.role || 'staff').toLowerCase(),
      email: s.email || '',
      hourly_rate_cents: Math.max(0, Math.trunc(Number(s.hourly_rate_cents) || 0)),
      dual_rate_floor_cents: Math.max(0, Math.trunc(Number(s.dual_rate_floor_cents) || 0)),
      total_clock_hours: 0,
      dealing_hours: 0,
      floor_hours: 0,
      regular_hours: 0,
      overtime_hours: 0,
      downs_dealt: 0,
      raw_toke_gross_cents: 0,
      raw_declared_tips_cents: 0,
      toke_pool_cents: 0,
      declared_tips_cents: 0,
      acknowledged_tips_cents: 0,
      unacknowledged_toke_count: 0,
    });
    if (name) staffIdByName.set(name.toLowerCase(), key);
  }

  for (const d of Array.isArray(dealerRows) ? dealerRows : []) {
    if (!d?.id) continue;
    if (d.employee_id && byStaffId.has(String(d.employee_id))) {
      staffIdByDealerId.set(String(d.id), String(d.employee_id));
    } else if (d.name && staffIdByName.has(String(d.name).trim().toLowerCase())) {
      staffIdByDealerId.set(String(d.id), staffIdByName.get(String(d.name).trim().toLowerCase()));
    }
  }

  const ensureEntry = (staffKey, fallbackName, fallbackRole = 'dealer') => {
    if (byStaffId.has(staffKey)) return byStaffId.get(staffKey);
    const entry = {
      staff_id: staffKey,
      display_name: String(fallbackName || 'Dealer').trim(),
      role: fallbackRole,
      email: '',
      hourly_rate_cents: 0,
      dual_rate_floor_cents: 0,
      total_clock_hours: 0,
      dealing_hours: 0,
      floor_hours: 0,
      regular_hours: 0,
      overtime_hours: 0,
      downs_dealt: 0,
      raw_toke_gross_cents: 0,
      raw_declared_tips_cents: 0,
      toke_pool_cents: 0,
      declared_tips_cents: 0,
      acknowledged_tips_cents: 0,
      unacknowledged_toke_count: 0,
    };
    byStaffId.set(staffKey, entry);
    return entry;
  };

  for (const c of Array.isArray(clockRows) ? clockRows : []) {
    if (!c?.staff_id) continue;
    const entry = ensureEntry(String(c.staff_id), 'Staff Member', 'staff');
    let hrs = Number(c.hours_worked);
    if (!Number.isFinite(hrs) || hrs <= 0) {
      const inMs = Date.parse(String(c.clock_in || ''));
      const outMs = Date.parse(String(c.clock_out || ''));
      if (Number.isFinite(inMs) && Number.isFinite(outMs) && outMs > inMs) {
        const breakMins = Math.max(0, Number(c.break_minutes) || 0);
        hrs = Math.max(0, (outMs - inMs) / 3_600_000 - breakMins / 60);
      } else {
        hrs = 0;
      }
    }
    entry.total_clock_hours = round2(entry.total_clock_hours + hrs);
  }

  for (const rot of Array.isArray(rotationRows) ? rotationRows : []) {
    const mappedStaffId =
      (rot?.dealer_id && staffIdByDealerId.get(String(rot.dealer_id)))
      || (rot?.dealer_id && byStaffId.has(String(rot.dealer_id)) ? String(rot.dealer_id) : null)
      || (rot?.dealer_name && staffIdByName.get(String(rot.dealer_name).trim().toLowerCase()))
      || (rot?.dealer_id ? `dealer:${rot.dealer_id}` : null);
    if (!mappedStaffId) continue;
    const entry = ensureEntry(mappedStaffId, rot.dealer_name || 'Dealer', 'dealer');

    let mins = Number(rot.duration_minutes);
    if (!Number.isFinite(mins) || mins <= 0) {
      const sMs = Date.parse(String(rot.started_at || ''));
      const eMs = Date.parse(String(rot.ended_at || ''));
      mins = Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs
        ? (eMs - sMs) / 60_000
        : 30;
    }
    entry.downs_dealt += 1;
    entry.dealing_hours = round2(entry.dealing_hours + mins / 60);
  }

  for (const tk of Array.isArray(tokeRows) ? tokeRows : []) {
    const mappedStaffId =
      (tk?.staff_id && byStaffId.has(String(tk.staff_id)) ? String(tk.staff_id) : null)
      || (tk?.dealer_id && staffIdByDealerId.get(String(tk.dealer_id)))
      || (tk?.dealer_name && staffIdByName.get(String(tk.dealer_name).trim().toLowerCase()))
      || (tk?.staff_id ? String(tk.staff_id) : (tk?.dealer_id ? `dealer:${tk.dealer_id}` : null));
    if (!mappedStaffId) continue;
    const entry = ensureEntry(mappedStaffId, tk.dealer_name || 'Dealer', 'dealer');

    const grossCents = Math.max(0, Math.trunc(Number(tk.gross_amount_cents) || 0));
    const declaredCents = Math.max(0, Math.trunc(Number(tk.declared_tips_cents) || 0));
    const paymentMethod = String(tk.payment_method || '').trim().toLowerCase();
    const settlementType = String(tk.settlement_type || '').trim().toLowerCase();
    const isPaycheckTokePool =
      paymentMethod === 'payroll' || settlementType === 'tournament_toke_pool';
    const hasDeclaredTipsField =
      tk.declared_tips_cents !== undefined && tk.declared_tips_cents !== null;
    const singleBucketCents = isPaycheckTokePool
      ? grossCents
      : (hasDeclaredTipsField ? declaredCents : grossCents);

    entry.raw_toke_gross_cents += grossCents;
    entry.raw_declared_tips_cents += declaredCents;

    if (isPaycheckTokePool) {
      entry.toke_pool_cents += singleBucketCents;
    } else {
      entry.declared_tips_cents += singleBucketCents;
    }

    if (tk.dealer_acknowledged_at) {
      entry.acknowledged_tips_cents += singleBucketCents;
    } else {
      entry.unacknowledged_toke_count += 1;
    }
    const settledDowns = Number(tk.downs_dealt) || 0;
    if (entry.downs_dealt === 0 && settledDowns > 0) {
      entry.downs_dealt = settledDowns;
    }
  }

  const employees = [];
  for (const entry of byStaffId.values()) {
    const effectiveTotalHours = Math.max(entry.total_clock_hours, entry.dealing_hours);
    if (
      effectiveTotalHours <= 0
      && entry.downs_dealt <= 0
      && entry.toke_pool_cents <= 0
      && entry.declared_tips_cents <= 0
    ) {
      continue;
    }

    const isDualRate = entry.role === 'dualrate' || entry.dual_rate_floor_cents > 0;
    const dealingHours = isDualRate
      ? round2(Math.min(effectiveTotalHours, entry.dealing_hours))
      : (entry.role === 'dealer' ? effectiveTotalHours : round2(Math.min(effectiveTotalHours, entry.dealing_hours)));
    const floorHours = isDualRate
      ? round2(Math.max(0, effectiveTotalHours - dealingHours))
      : (entry.role !== 'dealer' ? round2(Math.max(0, effectiveTotalHours - dealingHours)) : 0);

    const regularHours = round2(Math.min(40, effectiveTotalHours));
    const overtimeHours = round2(Math.max(0, effectiveTotalHours - 40));

    const baseRateCents = entry.hourly_rate_cents;
    const floorRateCents = isDualRate && entry.dual_rate_floor_cents > 0
      ? entry.dual_rate_floor_cents
      : baseRateCents;

    const baseWagesCents = Math.round(dealingHours * baseRateCents + floorHours * floorRateCents);
    const overtimePremiumCents = overtimeHours > 0
      ? Math.round(overtimeHours * 0.5 * Math.max(baseRateCents, floorRateCents))
      : 0;
    const grossWagesCents = baseWagesCents + overtimePremiumCents;
    const totalTipsCents = entry.toke_pool_cents + entry.declared_tips_cents;
    const totalCompCents = grossWagesCents + totalTipsCents;

    employees.push({
      staff_id: entry.staff_id,
      display_name: entry.display_name,
      role: entry.role,
      email: entry.email,
      total_hours: effectiveTotalHours,
      regular_hours: regularHours,
      overtime_hours: overtimeHours,
      dealing_hours: dealingHours,
      dual_rate_floor_hours: floorHours,
      downs_dealt: entry.downs_dealt,
      hourly_rate_usd: round2(baseRateCents / 100),
      dual_rate_floor_usd: round2(floorRateCents / 100),
      gross_wages_usd: round2(grossWagesCents / 100),
      toke_gross_cents: entry.raw_toke_gross_cents,
      declared_tips_cents: entry.raw_declared_tips_cents,
      toke_pool_cents: entry.toke_pool_cents,
      cash_declared_tips_cents: entry.declared_tips_cents,
      acknowledged_tips_cents: entry.acknowledged_tips_cents,
      unacknowledged_toke_count: entry.unacknowledged_toke_count,
      toke_pool_tips_usd: round2(entry.toke_pool_cents / 100),
      declared_tips_usd: round2(entry.declared_tips_cents / 100),
      acknowledged_tips_usd: round2(entry.acknowledged_tips_cents / 100),
      total_tips_usd: round2(totalTipsCents / 100),
      total_compensation_usd: round2(totalCompCents / 100),
    });
  }

  employees.sort((a, b) => a.display_name.localeCompare(b.display_name));
  return employees;
}

/**
 * Format aggregated payroll rows into Gusto, ADP, or Paychex CSV with formula-injection protection.
 * @param {any[]} [employees]
 * @param {string} [format]
 * @param {{ venueId?: string | number, endDate?: string }} [opts]
 */
export function formatPayrollCsv(employees = [], format = 'gusto', { venueId = '', endDate = '' } = {}) {
  const fmt = String(format || 'gusto').toLowerCase();
  const lines = [];

  if (fmt === 'adp') {
    const headers = [
      'Co Code',
      'Batch ID',
      'File #',
      'Employee Name',
      'Role',
      'Reg Hours',
      'O/T Hours',
      'Dealing Hours',
      'Dual-Rate Floor Hours',
      'Base Rate',
      'Floor Rate',
      'Downs Dealt',
      'Gross Wages',
      'Toke Pool Tips',
      'Declared Tips',
    ];
    lines.push(headers.map(escapeCsvCell).join(','));
    for (const emp of employees) {
      lines.push([
        `CMDR${venueId}`,
        endDate.replace(/-/g, '') || 'BATCH01',
        emp.staff_id,
        emp.display_name,
        emp.role,
        emp.regular_hours.toFixed(2),
        emp.overtime_hours.toFixed(2),
        emp.dealing_hours.toFixed(2),
        emp.dual_rate_floor_hours.toFixed(2),
        emp.hourly_rate_usd.toFixed(2),
        emp.dual_rate_floor_usd.toFixed(2),
        String(emp.downs_dealt),
        emp.gross_wages_usd.toFixed(2),
        emp.toke_pool_tips_usd.toFixed(2),
        emp.declared_tips_usd.toFixed(2),
      ].map(escapeCsvCell).join(','));
    }
    return lines.join('\r\n');
  }

  if (fmt === 'paychex') {
    const headers = [
      'Worker ID',
      'Employee Name',
      'Role',
      'Check Date',
      'Regular Hours',
      'Overtime Hours',
      'Dual-Rate Floor Hours',
      'Hourly Rate',
      'Dual-Rate Floor Rate',
      'Downs Dealt',
      'Gross Wages',
      'Paychex Tips (Tokes + Declared)',
      'Total Compensation',
    ];
    lines.push(headers.map(escapeCsvCell).join(','));
    for (const emp of employees) {
      lines.push([
        emp.staff_id,
        emp.display_name,
        emp.role,
        endDate,
        emp.regular_hours.toFixed(2),
        emp.overtime_hours.toFixed(2),
        emp.dual_rate_floor_hours.toFixed(2),
        emp.hourly_rate_usd.toFixed(2),
        emp.dual_rate_floor_usd.toFixed(2),
        String(emp.downs_dealt),
        emp.gross_wages_usd.toFixed(2),
        emp.total_tips_usd.toFixed(2),
        emp.total_compensation_usd.toFixed(2),
      ].map(escapeCsvCell).join(','));
    }
    return lines.join('\r\n');
  }

  // Default: Gusto CSV
  const headers = [
    'First Name',
    'Last Name',
    'Staff ID',
    'Email',
    'Role',
    'Regular Hours',
    'Overtime Hours',
    'Dealing Hours',
    'Dual-Rate Floor Hours',
    'Hourly Rate USD',
    'Dual-Rate Floor USD',
    'Downs Dealt',
    'Gross Wages USD',
    'Paycheck Tips (Toke Pool) USD',
    'Cash Tips (Declared) USD',
    'Total Compensation USD',
  ];
  lines.push(headers.map(escapeCsvCell).join(','));
  for (const emp of employees) {
    const { firstName, lastName } = splitFirstLastName(emp.display_name);
    lines.push([
      firstName,
      lastName,
      emp.staff_id,
      emp.email,
      emp.role,
      emp.regular_hours.toFixed(2),
      emp.overtime_hours.toFixed(2),
      emp.dealing_hours.toFixed(2),
      emp.dual_rate_floor_hours.toFixed(2),
      emp.hourly_rate_usd.toFixed(2),
      emp.dual_rate_floor_usd.toFixed(2),
      String(emp.downs_dealt),
      emp.gross_wages_usd.toFixed(2),
      emp.toke_pool_tips_usd.toFixed(2),
      emp.declared_tips_usd.toFixed(2),
      emp.total_compensation_usd.toFixed(2),
    ].map(escapeCsvCell).join(','));
  }
  return lines.join('\r\n');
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
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Payroll Export')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Payroll Export')) return;

    const format = String(req.query?.format || 'gusto').trim().toLowerCase();
    if (!SUPPORTED_PAYROLL_FORMATS.includes(format)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_FORMAT', message: 'Format Must Be Gusto, ADP, Paychex, Or JSON' },
      });
    }

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const todayStr = businessDateKey(new Date(), timeZone, rolloverHour) || '2026-12-27';
    const fourteenAgoStr = addDaysToKey(todayStr, -13) || todayStr;
    const startDate = req.query?.start_date ? String(req.query.start_date).trim() : fourteenAgoStr;
    const endDate = req.query?.end_date ? String(req.query.end_date).trim() : todayStr;

    if (!isDateKey(startDate) || !isDateKey(endDate) || startDate > endDate) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid start_date And end_date (YYYY-MM-DD) Required' },
      });
    }

    const startDt = zonedTimeToDate(startDate, timeZone, rolloverHour, 0);
    const nextDayKey = addDaysToKey(endDate, 1) || endDate;
    const endExclusiveDt = zonedTimeToDate(nextDayKey, timeZone, rolloverHour, 0);
    const startIso = startDt ? startDt.toISOString() : new Date(0).toISOString();
    const endExclusiveIso = endExclusiveDt ? endExclusiveDt.toISOString() : new Date().toISOString();

    const [staffPages, dealersPages, clockPages, rotPages, tokePages] = await Promise.all([
      readAllPages(() =>
        supabase
          .from('commander_staff')
          .select('id, venue_id, display_name, role, email, hourly_rate_cents, dual_rate_floor_cents, is_active')
          .eq('venue_id', venueId)
      ),
      readAllPages(() =>
        supabase
          .from('commander_dealers')
          .select('id, venue_id, employee_id, user_id, name, is_active')
          .eq('venue_id', venueId)
      ),
      readAllPages(() =>
        supabase
          .from('commander_time_clock')
          .select('id, venue_id, staff_id, clock_in, clock_out, break_minutes, hours_worked')
          .eq('venue_id', venueId)
          .gte('clock_in', startIso)
          .lt('clock_in', endExclusiveIso)
      ),
      readAllPages(() =>
        supabase
          .from('commander_dealer_rotations')
          .select('id, venue_id, dealer_id, dealer_name, started_at, ended_at, duration_minutes, hands_dealt, tips_reported')
          .eq('venue_id', venueId)
          .gte('started_at', startIso)
          .lt('started_at', endExclusiveIso)
      ),
      readAllPages(() => {
        const q = supabase
          .from('commander_dealer_toke_settlements')
          .select('id, venue_id, business_date, settlement_type, dealer_id, staff_id, dealer_name, downs_dealt, gross_amount_cents, declared_tips_cents, payment_method, dealer_acknowledged_at, dealer_acknowledged_by, dealer_ack_method');
        if (!q || typeof q.eq !== 'function') return null;
        return q
          .eq('venue_id', venueId)
          .gte('business_date', startDate)
          .lte('business_date', endDate);
      }).catch(() => ({ rows: [], truncated: false, pages: 0 })),
    ]);

    const employees = aggregateVenuePayroll({
      staffRows: staffPages.rows || [],
      dealerRows: dealersPages.rows || [],
      clockRows: clockPages.rows || [],
      rotationRows: rotPages.rows || [],
      tokeRows: tokePages.rows || [],
    });

    await logAudit({
      venueId,
      staffId: staff.id || null,
      userId: staff.user_id || staff.linked_user_id || null,
      actorType: 'staff',
      action: 'export_dealer_dualrate_payroll',
      actionCategory: 'admin',
      targetType: 'commander_staff',
      targetId: `${startDate}..${endDate}`,
      changes: {
        format,
        start_date: startDate,
        end_date: endDate,
        employee_count: employees.length,
      },
      req,
    });

    if (format === 'json') {
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          start_date: startDate,
          end_date: endDate,
          employee_count: employees.length,
          employees,
        },
      });
    }

    const csv = formatPayrollCsv(employees, format, { venueId, endDate });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="commander-payroll-${format}-${venueId}-${startDate}-to-${endDate}.csv"`,
    );
    return res.status(200).send(`\uFEFF${csv}`);
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.warn('[exports/payroll] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Generate Payroll Export' },
      });
    }
  }
}
