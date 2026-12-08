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

function isShiftOnTime(entry) {
  if (!entry || typeof entry !== 'object') return true;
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
  return true;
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
    if (isShiftOnTime(entry)) {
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
    const punctualityPct = b.shiftsWorked > 0
      ? round1((b.onTimeShifts / b.shiftsWorked) * 100)
      : 100;

    const effectiveVoids = b.voidedOriginalTxns > 0 ? b.voidedOriginalTxns : b.voidAuditTxns;
    const effectiveTotal = Math.max(b.processedTxns, effectiveVoids);
    const cageAccuracyPct = effectiveTotal > 0
      ? Math.max(0, Math.min(100, round1(((effectiveTotal - effectiveVoids) / effectiveTotal) * 100)))
      : 100;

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
    if (sc.shifts_worked > 0) {
      punctualitySum += Number(sc.punctuality_pct) || 0;
      punctualityCount += 1;
    }
    if (sc.cashier_txns_count > 0) {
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
    avg_punctuality_pct: punctualityCount > 0 ? round1(punctualitySum / punctualityCount) : 100,
    avg_cage_accuracy_pct: accuracyCount > 0 ? round1(accuracySum / accuracyCount) : 100,
    grade_counts: gradeCounts,
  };
}

async function safeSelect(queryFactory) {
  try {
    const { data, error } = await queryFactory();
    if (error) return [];
    return Array.isArray(data) ? data : [];
  } catch {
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
    const sinceIso = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();

    const sb = getSupabase();

    const [staffRows, floorCallRows, rotationRows, cashierTableRows, cashTableRows, clockRows] = await Promise.all([
      safeSelect(() =>
        sb
          .from('commander_staff')
          .select('id, display_name, role, is_active, user_id, linked_user_id')
          .eq('venue_id', venueId)
          .order('display_name', { ascending: true })
          .limit(500)
      ),
      safeSelect(() =>
        sb
          .from('commander_floor_calls')
          .select('id, responded_by, created_at, responded_at, status')
          .eq('venue_id', venueId)
          .gte('created_at', sinceIso)
          .limit(5000)
      ),
      safeSelect(() =>
        sb
          .from('commander_dealer_rotations')
          .select('id, dealer_id, dealer_name, started_at, ended_at')
          .eq('venue_id', venueId)
          .gte('started_at', sinceIso)
          .limit(5000)
      ),
      safeSelect(() =>
        sb
          .from('commander_cashier_transactions')
          .select('id, type, processed_by, voided_by, voided_at, status, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', sinceIso)
          .limit(5000)
      ),
      safeSelect(() =>
        sb
          .from('commander_cash_transactions')
          .select('id, type, processed_by, voided_by, voided_at, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', sinceIso)
          .limit(5000)
      ),
      safeSelect(() =>
        sb
          .from('commander_time_clock')
          .select('id, staff_id, clock_in, clock_out, hours_worked')
          .eq('venue_id', venueId)
          .gte('clock_in', sinceIso)
          .limit(5000)
      ),
    ]);

    const cashierTxns = cashierTableRows.length > 0 ? cashierTableRows : cashTableRows;

    const scorecards = computeStaffSlaScorecards({
      staff: staffRows,
      floorCalls: floorCallRows,
      rotations: rotationRows,
      cashierTxns,
      timeEntries: clockRows,
    });
    const summary = computeStaffSlaSummary(scorecards);

    return res.status(200).json({
      success: true,
      data: {
        scorecards,
        summary,
        window_days: windowDays,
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
