/**
 * Staff And Floor SLA Scorecards API
 * GET /api/commander/reports/staff-sla?venue_id=...&days=30
 *
 * Computes per-staff operational SLA scorecards combining:
 * - Floor call response times & SLA letter grade (A <= 60s, B <= 120s, C <= 240s, D > 240s)
 * - Dealer rotations (downs dealt)
 * - Shift count & clock-in punctuality percentage
 * - Cashier cage accuracy percentage (non-voided vs voided/discrepant transactions)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { addDaysToKey, businessDateKey, businessDayRange, zonedParts } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/staff-sla');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function round1(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10) / 10;
}

export function gradeSlaSeconds(avgSec) {
  if (avgSec === null || avgSec === undefined) return 'N/A';
  const n = Number(avgSec);
  if (!Number.isFinite(n) || n < 0) return 'N/A';
  if (n <= 60) return 'A';
  if (n <= 120) return 'B';
  if (n <= 240) return 'C';
  return 'D';
}

function parseTimestampMs(val) {
  if (!val) return NaN;
  const ms = new Date(val).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

function extractFloorCallResponseSec(call) {
  if (!call || typeof call !== 'object') return null;
  const direct = call.response_sec ?? call.response_seconds ?? call.sla_seconds;
  if (direct !== undefined && direct !== null && direct !== '') {
    const n = Number(direct);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  const startMs = parseTimestampMs(call.created_at || call.called_at);
  const endMs = parseTimestampMs(call.responded_at || call.acknowledged_at || call.resolved_at);
  if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
    return (endMs - startMs) / 1000;
  }
  return null;
}

/**
 * True or false only when the clock-in can be compared with a scheduled start.
 * A shift with nothing to compare against is null: it is worked, not rated.
 */
function isShiftOnTime(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.on_time === 'boolean') return entry.on_time;
  if (typeof entry.is_late === 'boolean') return !entry.is_late;
  if (entry.late_minutes !== undefined && entry.late_minutes !== null && entry.late_minutes !== '') {
    const mins = Number(entry.late_minutes);
    if (Number.isFinite(mins)) return mins <= 5;
  }
  const scheduledMs = parseTimestampMs(entry.scheduled_start || entry.shift_start);
  const clockInMs = parseTimestampMs(entry.clock_in || entry.clocked_in_at);
  if (Number.isFinite(scheduledMs) && Number.isFinite(clockInMs)) {
    return clockInMs - scheduledMs <= 5 * 60 * 1000;
  }
  return null;
}

const SCHEDULE_MATCH_WINDOW_MIN = 6 * 60;

function wallMinutes(year, month, day, hour, minute) {
  const ms = Date.UTC(year, month - 1, day, hour, minute);
  return Number.isFinite(ms) ? ms / 60000 : NaN;
}

/**
 * Pair each clock-in with the nearest scheduled shift of the same staff member
 * (venue wall-clock time, within six hours) and record how late it was. A
 * clock-in with no scheduled shift is returned untouched, so it stays unrated.
 */
export function attachScheduledLateness(timeEntries = [], scheduledShifts = [], timeZone) {
  const byStaff = new Map();
  (Array.isArray(scheduledShifts) ? scheduledShifts : []).forEach((shift) => {
    if (!shift || !shift.staff_id) return;
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(shift.shift_date || ''));
    const timeMatch = /^(\d{1,2}):(\d{2})/.exec(String(shift.start_time || ''));
    if (!dateMatch || !timeMatch) return;
    const startMin = wallMinutes(
      Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3]),
      Number(timeMatch[1]), Number(timeMatch[2])
    );
    if (!Number.isFinite(startMin)) return;
    const key = String(shift.staff_id);
    if (!byStaff.has(key)) byStaff.set(key, []);
    byStaff.get(key).push(startMin);
  });

  return (Array.isArray(timeEntries) ? timeEntries : []).map((entry) => {
    if (!entry || typeof entry !== 'object' || !entry.staff_id || !entry.clock_in) return entry;
    const starts = byStaff.get(String(entry.staff_id));
    if (!starts || starts.length === 0) return entry;
    const parts = zonedParts(new Date(entry.clock_in), timeZone);
    if (!parts) return entry;
    const clockMin = wallMinutes(parts.year, parts.month, parts.day, parts.hour, parts.minute);
    if (!Number.isFinite(clockMin)) return entry;
    let best = null;
    starts.forEach((startMin) => {
      const diff = clockMin - startMin;
      if (Math.abs(diff) > SCHEDULE_MATCH_WINDOW_MIN) return;
      if (best === null || Math.abs(diff) < Math.abs(best)) best = diff;
    });
    if (best === null) return entry;
    return { ...entry, late_minutes: Math.round(best) };
  });
}

/**
 * Pure scorecard calculator for staff SLA, dealer downs, punctuality, and cage accuracy.
 */
export function computeStaffSlaScorecards({
  staff = [],
  floorCalls = [],
  rotations = [],
  cashierTxns = [],
  timeEntries = [],
} = {}) {
  const staffList = Array.isArray(staff) ? staff : [];
  const callList = Array.isArray(floorCalls) ? floorCalls : [];
  const rotationList = Array.isArray(rotations) ? rotations : [];
  const txnList = Array.isArray(cashierTxns) ? cashierTxns : [];
  const entryList = Array.isArray(timeEntries) ? timeEntries : [];

  const buckets = new Map();
  const idIndex = new Map();
  const nameIndex = new Map();

  const ensureBucket = (rawId, fallbackName, fallbackRole = 'staff', isActive = true) => {
    const key = String(rawId);
    let b = buckets.get(key);
    if (!b) {
      b = {
        staff_id: rawId,
        display_name: fallbackName || 'Staff Member',
        role: fallbackRole || 'staff',
        is_active: isActive !== false,
        slaSumSec: 0,
        slaCount: 0,
        downsDealt: 0,
        shiftsWorked: 0,
        ratedShifts: 0,
        onTimeShifts: 0,
        processedTxns: 0,
        voidedOriginalTxns: 0,
        voidAuditTxns: 0,
      };
      buckets.set(key, b);
      idIndex.set(key, b);
    }
    return b;
  };

  staffList.forEach((s) => {
    if (!s || s.id === undefined || s.id === null) return;
    const displayName = String(s.display_name || s.name || 'Staff Member').trim() || 'Staff Member';
    const b = ensureBucket(s.id, displayName, s.role || 'staff', s.is_active !== false);
    idIndex.set(String(s.id), b);
    if (s.user_id) idIndex.set(String(s.user_id), b);
    if (s.linked_user_id) idIndex.set(String(s.linked_user_id), b);
    if (s.dealer_id) idIndex.set(String(s.dealer_id), b);
    if (s.employee_id) idIndex.set(String(s.employee_id), b);
    const normName = displayName.toLowerCase();
    if (normName && !nameIndex.has(normName)) {
      nameIndex.set(normName, b);
    }
  });

  const findBucket = (candidateIds, candidateName) => {
    for (const cid of candidateIds) {
      if (cid !== undefined && cid !== null && cid !== '') {
        const hit = idIndex.get(String(cid));
        if (hit) return hit;
      }
    }
    if (candidateName) {
      const hit = nameIndex.get(String(candidateName).trim().toLowerCase());
      if (hit) return hit;
    }
    return null;
  };

  callList.forEach((call) => {
    if (!call || typeof call !== 'object') return;
    const responseSec = extractFloorCallResponseSec(call);
    if (responseSec === null) return;
    const b = findBucket(
      [call.responded_by, call.staff_id, call.resolved_by],
      call.responded_by_name || call.staff_name
    );
    if (!b) return;
    b.slaSumSec += responseSec;
    b.slaCount += 1;
  });

  rotationList.forEach((rot) => {
    if (!rot || typeof rot !== 'object') return;
    const b = findBucket(
      [rot.staff_id, rot.dealer_id],
      rot.dealer_name || rot.staff_name
    );
    if (!b) return;
    const rawDowns = Number(rot.downs_count);
    b.downsDealt += Number.isFinite(rawDowns) && rawDowns > 0 ? Math.round(rawDowns) : 1;
  });

  entryList.forEach((entry) => {
    if (!entry || typeof entry !== 'object') return;
    const b = findBucket(
      [entry.staff_id, entry.user_id],
      entry.staff_name || entry.display_name
    );
    if (!b) return;
    b.shiftsWorked += 1;
    const onTime = isShiftOnTime(entry);
    if (onTime === null) return;
    b.ratedShifts += 1;
    if (onTime) {
      b.onTimeShifts += 1;
    }
  });

  txnList.forEach((tx) => {
    if (!tx || typeof tx !== 'object') return;
    const txType = String(tx.type || '').toLowerCase();
    const b = findBucket(
      [tx.processed_by, tx.staff_id, tx.cashier_id, tx.voided_by],
      tx.staff_name || tx.cashier_name
    );
    if (!b) return;

    if (txType === 'void') {
      b.voidAuditTxns += 1;
      return;
    }

    b.processedTxns += 1;
    const isVoided = Boolean(
      tx.voided_at ||
      tx.is_voided ||
      tx.has_discrepancy ||
      String(tx.status || '').toLowerCase() === 'voided'
    );
    if (isVoided) {
      b.voidedOriginalTxns += 1;
    }
  });

  const scorecards = Array.from(buckets.values()).map((b) => {
    const avgFloorCallSec = b.slaCount > 0 ? round1(b.slaSumSec / b.slaCount) : null;
    const slaGrade = gradeSlaSeconds(avgFloorCallSec);
    // No number is printed for work that did not happen: a staff member with
    // no shift that could be compared with a schedule, or no cage activity,
    // reads null (the screen says No Data), never a perfect 100.
    const punctualityPct = b.ratedShifts > 0
      ? round1((b.onTimeShifts / b.ratedShifts) * 100)
      : null;

    const effectiveVoids = b.voidedOriginalTxns > 0 ? b.voidedOriginalTxns : b.voidAuditTxns;
    const effectiveTotal = Math.max(b.processedTxns, effectiveVoids);
    const cageAccuracyPct = effectiveTotal > 0
      ? Math.max(0, Math.min(100, round1(((effectiveTotal - effectiveVoids) / effectiveTotal) * 100)))
      : null;

    return {
      staff_id: b.staff_id,
      display_name: b.display_name,
      role: b.role,
      is_active: b.is_active,
      floor_calls_handled: b.slaCount,
      avg_floor_call_sla_sec: avgFloorCallSec,
      sla_grade: slaGrade,
      downs_dealt: b.downsDealt,
      shifts_worked: b.shiftsWorked,
      rated_shifts: b.ratedShifts,
      punctuality_pct: punctualityPct,
      cashier_txns_count: effectiveTotal,
      void_count: effectiveVoids,
      cage_accuracy_pct: cageAccuracyPct,
    };
  });

  const gradeRank = { A: 1, B: 2, C: 3, D: 4, 'N/A': 5 };
  scorecards.sort((a, b) => {
    const gr = (gradeRank[a.sla_grade] || 5) - (gradeRank[b.sla_grade] || 5);
    if (gr !== 0) return gr;
    if (b.downs_dealt !== a.downs_dealt) return b.downs_dealt - a.downs_dealt;
    if (b.cashier_txns_count !== a.cashier_txns_count) return b.cashier_txns_count - a.cashier_txns_count;
    return String(a.display_name || '').localeCompare(String(b.display_name || ''));
  });

  return scorecards;
}

export function computeStaffSlaSummary(scorecards = []) {
  const list = Array.isArray(scorecards) ? scorecards : [];
  const gradeCounts = { A: 0, B: 0, C: 0, D: 0 };
  let weightedSlaSum = 0;
  let totalCalls = 0;
  let totalDowns = 0;
  let totalShifts = 0;
  let punctualitySum = 0;
  let punctualityCount = 0;
  let accuracySum = 0;
  let accuracyCount = 0;
  let gradedStaff = 0;

  list.forEach((sc) => {
    if (sc.sla_grade && Object.prototype.hasOwnProperty.call(gradeCounts, sc.sla_grade)) {
      gradeCounts[sc.sla_grade] += 1;
      gradedStaff += 1;
    }
    if (sc.avg_floor_call_sla_sec !== null && sc.floor_calls_handled > 0) {
      weightedSlaSum += sc.avg_floor_call_sla_sec * sc.floor_calls_handled;
      totalCalls += sc.floor_calls_handled;
    }
    totalDowns += Number(sc.downs_dealt) || 0;
    totalShifts += Number(sc.shifts_worked) || 0;
    if (sc.punctuality_pct !== null && sc.punctuality_pct !== undefined) {
      punctualitySum += Number(sc.punctuality_pct) || 0;
      punctualityCount += 1;
    }
    if (sc.cashier_txns_count > 0 && sc.cage_accuracy_pct !== null && sc.cage_accuracy_pct !== undefined) {
      accuracySum += Number(sc.cage_accuracy_pct) || 0;
      accuracyCount += 1;
    }
  });

  const avgFloorCallSec = totalCalls > 0 ? round1(weightedSlaSum / totalCalls) : null;
  return {
    total_staff: list.length,
    graded_staff: gradedStaff,
    avg_floor_call_sla_sec: avgFloorCallSec,
    venue_sla_grade: gradeSlaSeconds(avgFloorCallSec),
    total_floor_calls_handled: totalCalls,
    total_downs_dealt: totalDowns,
    total_shifts_worked: totalShifts,
    avg_punctuality_pct: punctualityCount > 0 ? round1(punctualitySum / punctualityCount) : null,
    avg_cage_accuracy_pct: accuracyCount > 0 ? round1(accuracySum / accuracyCount) : null,
    grade_counts: gradeCounts,
  };
}

/**
 * One source read. A failed read is named in `unavailable` so the screen can
 * say which figures are missing; it is never passed off as an empty result.
 */
// `paged` reads the source 1,000 rows a page until done (r3 sweep 2026-12-11):
// the activity sources were one .limit(5000) request each, which PostgREST
// cuts to 1,000 rows, so a busy 30-day window scored staff on part of it.
async function readSource(label, unavailable, queryFactory, { paged = false } = {}) {
  try {
    const { data, error } = paged
      ? await readAllPages(queryFactory).then((r) => ({ data: r.rows, error: null }), (e) => ({ data: null, error: e }))
      : await queryFactory();
    if (error) {
      console.error('[reports/staff-sla] source read failed', { source: label, code: error.code, message: error.message });
      unavailable.push(label);
      return [];
    }
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('[reports/staff-sla] source read threw', { source: label, message: err?.message });
    unavailable.push(label);
    return [];
  }
}

// Auth: STAFF - requires valid staff session (Owner JWT or PIN terminal)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staffSession = await guardManager(req, res);
    if (!staffSession) return;

    const venueId = req.query?.venue_id || staffSession.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staffSession, { venue_id: venueId }, 'Staff SLA Scorecards')) return;

    const rawDays = parseInt(req.query?.days, 10);
    const windowDays = Number.isFinite(rawDays) ? Math.min(365, Math.max(1, rawDays)) : 30;

    const sb = getSupabase();

    const unavailable = [];
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
    const sinceDateKey = addDaysToKey(todayKey, -(windowDays - 1));
    const sinceIso = businessDayRange(sinceDateKey, timeZone, rolloverHour).start;

    const [staffRows, floorCallRows, rotationRows, cashTableRows, clockRows, scheduleRows] = await Promise.all([
      readSource('Staff Roster', unavailable, () =>
        sb
          .from('commander_staff')
          .select('id, display_name, role, is_active, user_id, linked_user_id')
          .eq('venue_id', venueId)
          .order('display_name', { ascending: true })
          .limit(500)
      ),
      readSource('Floor Calls', unavailable, () =>
        sb
          .from('commander_floor_calls')
          .select('id, responded_by, created_at, responded_at, status')
          .eq('venue_id', venueId)
          .gte('created_at', sinceIso),
        { paged: true }),
      readSource('Dealer Rotations', unavailable, () =>
        sb
          .from('commander_dealer_rotations')
          .select('id, dealer_id, dealer_name, started_at, ended_at')
          .eq('venue_id', venueId)
          .gte('started_at', sinceIso),
        { paged: true }),
      readSource('Cashier Transactions', unavailable, () =>
        sb
          .from('commander_cash_transactions')
          .select('id, type, processed_by, voided_by, voided_at, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', sinceIso),
        { paged: true }),
      readSource('Time Clock', unavailable, () =>
        sb
          .from('commander_time_clock')
          .select('id, staff_id, clock_in, clock_out, hours_worked')
          .eq('venue_id', venueId)
          .gte('clock_in', sinceIso),
        { paged: true }),
      // commander_staff_shifts.venue_id is text; the day before the window is
      // read too so an overnight shift still finds its scheduled start.
      readSource('Staff Schedule', unavailable, () =>
        sb
          .from('commander_staff_shifts')
          .select('id, staff_id, shift_date, start_time')
          .eq('venue_id', String(venueId))
          .gte('shift_date', addDaysToKey(sinceDateKey, -1)),
        { paged: true }),
    ]);

    // Without the roster there is nobody to score; say so instead of an empty table.
    if (unavailable.includes('Staff Roster')) {
      return res.status(500).json({ success: false, error: 'Could Not Load Staff Roster' });
    }

    // The cashier ledger is commander_cash_transactions (there is no
    // commander_cashier_transactions table; the old first read always failed).
    const cashierTxns = cashTableRows;
    const ratedClockRows = attachScheduledLateness(clockRows, scheduleRows, timeZone);

    const scorecards = computeStaffSlaScorecards({
      staff: staffRows,
      floorCalls: floorCallRows,
      rotations: rotationRows,
      cashierTxns,
      timeEntries: ratedClockRows,
    });
    const summary = computeStaffSlaSummary(scorecards);

    return res.status(200).json({
      success: true,
      data: {
        scorecards,
        summary,
        window_days: windowDays,
        unavailable_sources: unavailable,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] Staff SLA:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
