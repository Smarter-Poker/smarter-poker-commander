/**
 * Dealer Toke Pool & Payroll Export API
 * GET  /api/commander/dealers/toke-pool - Load dealer downs, worked hours, and saved toke pool runs
 * POST /api/commander/dealers/toke-pool - Compute cent-accurate split, log audit run, return ADP & Gusto CSVs
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardWriteStaff } from '../../../src/lib/commander/auth';
import { MANAGER_ROLES, CASHIER_ROLES, denyUnlessRole, hasRole } from '../../../src/lib/commander/roleGuard';
import { refuseIfDayClosed } from '../../../src/lib/commander/closedDayGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import {
  businessDateKey,
  businessDayRange,
  isDateKey,
} from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';

const TOKE_POOL_ACTION = 'toke_pool_finalize';
const TOKE_POOL_CATEGORY = 'dealer';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/toke-pool');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function toCents(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100);
}

function fromCents(cents) {
  return Math.round(Number(cents) || 0) / 100;
}

function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function isMissingRelationOrColumnError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  return (
    code === '42P01'
    || code === '42703'
    || code === 'PGRST204'
    || code === 'PGRST205'
    || /does not exist/i.test(msg)
    || /could not find the table/i.test(msg)
  );
}

/**
 * Strict RFC-4180 + spreadsheet formula-injection-safe CSV cell serializer.
 * Neutralizes any cell beginning with ', =, +, -, @, \t, or \r by prefixing a single quote.
 */
export function escapePayrollCsvCell(value) {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  let safe = raw;
  if (/^['=+\-@\t\r]/.test(safe)) {
    safe = `'${safe}`;
  }
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe.includes('\r') || safe !== raw) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Largest-remainder (Hamilton) cent allocator.
 * Guarantees exact integer cent sum === poolCents whenever totalWeight > 0.
 */
function allocateCentsByWeight(poolCents, weights) {
  const count = weights.length;
  const result = new Array(count).fill(0);
  if (poolCents <= 0 || count === 0) return result;

  const totalWeight = weights.reduce((acc, w) => acc + (w > 0 ? w : 0), 0);
  if (totalWeight <= 0) return result;

  const entries = [];
  let assigned = 0;

  for (let i = 0; i < count; i += 1) {
    const weight = weights[i] > 0 ? weights[i] : 0;
    if (weight <= 0) continue;
    const exact = (poolCents * weight) / totalWeight;
    const floorVal = Math.floor(exact);
    result[i] = floorVal;
    assigned += floorVal;
    entries.push({
      index: i,
      weight,
      remainder: exact - floorVal,
    });
  }

  let leftover = poolCents - assigned;
  if (leftover > 0 && entries.length > 0) {
    entries.sort((a, b) => {
      if (Math.abs(b.remainder - a.remainder) > 1e-12) {
        return b.remainder - a.remainder;
      }
      if (b.weight !== a.weight) {
        return b.weight - a.weight;
      }
      return a.index - b.index;
    });

    for (let i = 0; i < leftover; i += 1) {
      const target = entries[i % entries.length];
      result[target.index] += 1;
    }
  }

  return result;
}

/**
 * Pure helper: compute cent-accurate dealer toke distribution proportional to
 * cash downs + tournament downs, reconciling penny remainders so sum === total pool.
 *
 * @param {object} params
 * @param {Array<object>} [params.dealers]
 * @param {number} [params.cashTokePool]
 * @param {number} [params.tournamentStaffPool]
 */
export function calculateTokeDistribution({
  dealers = [],
  cashTokePool = 0,
  tournamentStaffPool = 0,
} = {}) {
  const safeDealers = Array.isArray(dealers) ? dealers : [];
  const cashPoolCents = Math.max(0, toCents(cashTokePool));
  const tournamentPoolCents = Math.max(0, toCents(tournamentStaffPool));
  const totalPoolCents = cashPoolCents + tournamentPoolCents;

  const normalized = safeDealers.map((d, idx) => {
    const hasExplicitSplit = (
      d?.cash_downs !== undefined
      || d?.cashDowns !== undefined
      || d?.tournament_downs !== undefined
      || d?.tournamentDowns !== undefined
    );
    const rawCashDowns = hasExplicitSplit
      ? (d?.cash_downs ?? d?.cashDowns ?? 0)
      : (d?.downs ?? d?.total_downs ?? 0);
    const rawTournamentDowns = hasExplicitSplit
      ? (d?.tournament_downs ?? d?.tournamentDowns ?? 0)
      : 0;

    const cashDowns = Math.max(0, Number(rawCashDowns) || 0);
    const tournamentDowns = Math.max(0, Number(rawTournamentDowns) || 0);
    const totalDowns = round2(cashDowns + tournamentDowns);
    const hoursWorked = round2(Math.max(0, Number(d?.hours_worked ?? d?.hoursWorked ?? 0) || 0));
    const overtimeHours = round2(Math.max(0, Number(d?.overtime_hours ?? d?.overtimeHours ?? 0) || 0));
    const regularHours = d?.regular_hours !== undefined || d?.regularHours !== undefined
      ? round2(Math.max(0, Number(d?.regular_hours ?? d?.regularHours ?? 0) || 0))
      : round2(Math.max(0, hoursWorked - overtimeHours));

    const dealerName = String(d?.dealer_name || d?.name || `Dealer ${idx + 1}`).trim();
    const dealerId = d?.dealer_id ?? d?.id ?? `dealer-${idx + 1}`;

    return {
      dealer_id: String(dealerId),
      dealer_name: dealerName,
      name: dealerName,
      employee_id: d?.employee_id ? String(d.employee_id).trim() : '',
      cash_downs: cashDowns,
      tournament_downs: tournamentDowns,
      total_downs: totalDowns,
      hours_worked: hoursWorked,
      regular_hours: regularHours,
      overtime_hours: overtimeHours,
    };
  });

  const cashWeightsRaw = normalized.map((d) => d.cash_downs);
  const tournamentWeightsRaw = normalized.map((d) => d.tournament_downs);
  const combinedWeights = normalized.map((d) => d.total_downs);
  const hoursWeights = normalized.map((d) => d.hours_worked);

  const totalCashDowns = cashWeightsRaw.reduce((acc, n) => acc + n, 0);
  const totalTournamentDowns = tournamentWeightsRaw.reduce((acc, n) => acc + n, 0);
  const totalDowns = combinedWeights.reduce((acc, n) => acc + n, 0);
  const totalHours = round2(hoursWeights.reduce((acc, n) => acc + n, 0));

  const effectiveCashWeights = totalCashDowns > 0
    ? cashWeightsRaw
    : totalDowns > 0
      ? combinedWeights
      : hoursWeights;

  const effectiveTournamentWeights = totalTournamentDowns > 0
    ? tournamentWeightsRaw
    : totalDowns > 0
      ? combinedWeights
      : hoursWeights;

  const cashSharesCents = allocateCentsByWeight(cashPoolCents, effectiveCashWeights);
  const tournamentSharesCents = allocateCentsByWeight(tournamentPoolCents, effectiveTournamentWeights);

  const rows = normalized.map((d, idx) => {
    const cashShareCents = cashSharesCents[idx] || 0;
    const tournamentShareCents = tournamentSharesCents[idx] || 0;
    const totalPayoutCents = cashShareCents + tournamentShareCents;

    return {
      ...d,
      cash_share_cents: cashShareCents,
      cash_share: fromCents(cashShareCents),
      tournament_share_cents: tournamentShareCents,
      tournament_share: fromCents(tournamentShareCents),
      total_payout_cents: totalPayoutCents,
      total_payout: fromCents(totalPayoutCents),
    };
  });

  const distributedCashCents = rows.reduce((acc, r) => acc + r.cash_share_cents, 0);
  const distributedTournamentCents = rows.reduce((acc, r) => acc + r.tournament_share_cents, 0);
  const distributedTotalCents = distributedCashCents + distributedTournamentCents;
  const eligibleDealerCount = rows.filter(
    (r) => r.total_downs > 0 || r.hours_worked > 0 || r.total_payout_cents > 0
  ).length;

  return {
    rows,
    summary: {
      dealer_count: rows.length,
      eligible_dealer_count: eligibleDealerCount,
      total_cash_downs: round2(totalCashDowns),
      total_tournament_downs: round2(totalTournamentDowns),
      total_downs: round2(totalDowns),
      total_hours: totalHours,
      cash_toke_pool: fromCents(cashPoolCents),
      tournament_staff_pool: fromCents(tournamentPoolCents),
      total_pool: fromCents(totalPoolCents),
      cash_toke_pool_cents: cashPoolCents,
      tournament_staff_pool_cents: tournamentPoolCents,
      total_pool_cents: totalPoolCents,
      distributed_cash_total: fromCents(distributedCashCents),
      distributed_tournament_total: fromCents(distributedTournamentCents),
      distributed_total: fromCents(distributedTotalCents),
      distributed_total_cents: distributedTotalCents,
      cash_rate_per_down: totalCashDowns > 0 ? round2((cashPoolCents / 100) / totalCashDowns) : 0,
      tournament_rate_per_down: totalTournamentDowns > 0
        ? round2((tournamentPoolCents / 100) / totalTournamentDowns)
        : 0,
      reconciled: distributedTotalCents === totalPoolCents || totalPoolCents === 0,
    },
  };
}

function splitFullName(fullName) {
  const cleaned = String(fullName || '').trim();
  if (!cleaned) return { firstName: '', lastName: '' };
  const parts = cleaned.split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0], lastName: '' };
  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(' '),
  };
}

/**
 * Pure helper: build ADP or Gusto Payroll CSV string with strict formula-injection protection.
 *
 * @param {Array<object>} rows
 * @param {'adp'|'gusto'} [provider='adp']
 * @param {string} [periodLabel='']
 * @returns {string}
 */
export function buildPayrollCsv(rows = [], provider = 'adp', periodLabel = '') {
  const safeRows = Array.isArray(rows) ? rows : [];
  const normalizedProvider = String(provider || 'adp').trim().toLowerCase() === 'gusto' ? 'gusto' : 'adp';
  const period = String(periodLabel || '').trim();

  if (normalizedProvider === 'gusto') {
    const headers = [
      'first_name',
      'last_name',
      'employee_id',
      'pay_period',
      'regular_hours',
      'overtime_hours',
      'cash_tips',
      'tournament_bonus',
      'total_toke_payout',
      'total_downs',
    ];
    const lines = [headers.map(escapePayrollCsvCell).join(',')];

    for (const row of safeRows) {
      const { firstName, lastName } = splitFullName(row?.dealer_name || row?.name || '');
      const regHours = Number(row?.regular_hours ?? row?.hours_worked ?? 0) || 0;
      const otHours = Number(row?.overtime_hours ?? 0) || 0;
      const cashShare = Number(row?.cash_share ?? 0) || 0;
      const tournShare = Number(row?.tournament_share ?? 0) || 0;
      const totalPayout = Number(row?.total_payout ?? (cashShare + tournShare)) || 0;
      const totalDowns = Number(row?.total_downs ?? ((Number(row?.cash_downs) || 0) + (Number(row?.tournament_downs) || 0))) || 0;

      lines.push([
        firstName,
        lastName,
        row?.employee_id || row?.dealer_id || '',
        period,
        regHours.toFixed(2),
        otHours.toFixed(2),
        cashShare.toFixed(2),
        tournShare.toFixed(2),
        totalPayout.toFixed(2),
        String(totalDowns),
      ].map(escapePayrollCsvCell).join(','));
    }

    return lines.join('\n');
  }

  // ADP Workforce Now / RUN Payroll Import CSV
  const headers = [
    'Co Code',
    'Batch ID',
    'File #',
    'Employee Name',
    'Pay Period',
    'Reg Hours',
    'O/T Hours',
    'Cash Downs',
    'Tournament Downs',
    'Cash Toke Earnings',
    'Tournament Staff Earnings',
    'Total Toke Earnings',
  ];
  const lines = [headers.map(escapePayrollCsvCell).join(',')];

  for (const row of safeRows) {
    const regHours = Number(row?.regular_hours ?? row?.hours_worked ?? 0) || 0;
    const otHours = Number(row?.overtime_hours ?? 0) || 0;
    const cashDowns = Number(row?.cash_downs ?? 0) || 0;
    const tournDowns = Number(row?.tournament_downs ?? 0) || 0;
    const cashShare = Number(row?.cash_share ?? 0) || 0;
    const tournShare = Number(row?.tournament_share ?? 0) || 0;
    const totalPayout = Number(row?.total_payout ?? (cashShare + tournShare)) || 0;

    lines.push([
      'CMD',
      period || 'TOKE',
      row?.employee_id || row?.dealer_id || '',
      row?.dealer_name || row?.name || '',
      period,
      regHours.toFixed(2),
      otHours.toFixed(2),
      String(cashDowns),
      String(tournDowns),
      cashShare.toFixed(2),
      tournShare.toFixed(2),
      totalPayout.toFixed(2),
    ].map(escapePayrollCsvCell).join(','));
  }

  return lines.join('\n');
}

function normalizeNameKey(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function computeEntryHours(entry) {
  if (entry?.hours_worked !== null && entry?.hours_worked !== undefined && Number.isFinite(Number(entry.hours_worked))) {
    return Math.max(0, Number(entry.hours_worked));
  }
  if (!entry?.clock_in) return 0;
  const startMs = new Date(entry.clock_in).getTime();
  const endMs = entry.clock_out ? new Date(entry.clock_out).getTime() : Date.now();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;
  const breakMins = Math.max(0, Number(entry.break_minutes) || 0);
  const netMins = Math.max(0, (endMs - startMs) / 60000 - breakMins);
  return round2(netMins / 60);
}

async function fetchTimeClockEntries(sb, venueId, rangeStartIso, rangeEndIso) {
  try {
    const { rows } = await readAllPages(
      () => sb
        .from('commander_time_clock')
        .select('id, staff_id, clock_in, clock_out, hours_worked')
        .eq('venue_id', venueId)
        .gte('clock_in', rangeStartIso)
        .lt('clock_in', rangeEndIso),
      { maxRows: 50000 }
    );
    return rows;
  } catch (err) {
    if (!isMissingRelationOrColumnError(err)) {
      console.warn('[TokePool] Time clock query warning:', err?.message || err);
      return [];
    }
  }

  try {
    const { rows } = await readAllPages(
      () => sb
        .from('commander_staff_time_entries')
        .select('id, staff_id, clock_in, clock_out, hours_worked')
        .eq('venue_id', venueId)
        .gte('clock_in', rangeStartIso)
        .lt('clock_in', rangeEndIso),
      { maxRows: 50000 }
    );
    return rows;
  } catch {
    // Non-critical fallback
  }

  return [];
}

async function fetchSavedTokeRuns(sb, venueId) {
  try {
    const { data, error } = await sb
      .from('commander_audit_logs')
      .select('id, created_at, action, action_category, target_type, target_id, changes, metadata')
      .eq('venue_id', venueId)
      .eq('action', TOKE_POOL_ACTION)
      .order('created_at', { ascending: false })
      .limit(20);

    if (error) {
      console.warn('[TokePool] Audit history warning:', error.message || error);
      return [];
    }

    return (Array.isArray(data) ? data : []).map((row) => {
      const changes = row?.changes && typeof row.changes === 'object' ? row.changes : {};
      const meta = row?.metadata && typeof row.metadata === 'object' ? row.metadata : {};
      return {
        id: row.id,
        created_at: row.created_at,
        business_date: changes.business_date || changes.start_date || '',
        start_date: changes.start_date || changes.business_date || '',
        end_date: changes.end_date || changes.business_date || '',
        period_label: changes.period_label || meta.period_label || changes.business_date || '',
        cash_toke_pool: round2(changes.cash_toke_pool ?? meta.cash_toke_pool ?? 0),
        tournament_staff_pool: round2(changes.tournament_staff_pool ?? meta.tournament_staff_pool ?? 0),
        total_pool: round2(changes.total_pool ?? meta.total_pool ?? 0),
        distributed_total: round2(changes.distributed_total ?? changes.total_pool ?? 0),
        dealer_count: Number(changes.dealer_count || (Array.isArray(changes.rows) ? changes.rows.length : 0)),
        total_downs: Number(changes.total_downs || 0),
        actor_name: meta.actor_name || 'Staff',
        notes: changes.notes || '',
        rows: Array.isArray(changes.rows) ? changes.rows : [],
      };
    });
  } catch (err) {
    console.warn('[TokePool] Audit history exception:', err?.message || err);
    return [];
  }
}

async function resolveAuditActor(sb, session) {
  if (!session?.id) return { staffId: null, userId: null };
  try {
    const { data, error } = await sb
      .from('commander_staff')
      .select('id')
      .eq('id', session.id)
      .maybeSingle();
    if (!error && data?.id) {
      return { staffId: data.id, userId: session.linked_user_id || session.user_id || null };
    }
  } catch {
    // Fallback to userId
  }
  return { staffId: null, userId: session.linked_user_id || session.user_id || session.id };
}

function resolveDateWindow(params, timeZone, rolloverHour = 0) {
  const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
  const rawBusinessDate = params?.business_date || params?.date || '';
  const rawStart = params?.start_date || '';
  const rawEnd = params?.end_date || '';

  let startKey = todayKey;
  let endKey = todayKey;

  if (rawStart || rawEnd) {
    if (rawStart && !isDateKey(String(rawStart).trim())) {
      return { error: 'Start Date Must Use YYYY-MM-DD Format' };
    }
    if (rawEnd && !isDateKey(String(rawEnd).trim())) {
      return { error: 'End Date Must Use YYYY-MM-DD Format' };
    }
    startKey = String(rawStart || rawEnd).trim();
    endKey = String(rawEnd || rawStart).trim();
  } else if (rawBusinessDate) {
    const cleaned = String(rawBusinessDate).trim();
    if (!isDateKey(cleaned)) {
      return { error: 'Business Date Must Use YYYY-MM-DD Format' };
    }
    startKey = cleaned;
    endKey = cleaned;
  }

  if (startKey > endKey) {
    return { error: 'Start Date Cannot Be After End Date' };
  }

  const startBounds = businessDayRange(startKey, timeZone, rolloverHour);
  const endBounds = businessDayRange(endKey, timeZone, rolloverHour);
  if (!startBounds || !endBounds) {
    return { error: 'Invalid Business Date Range' };
  }

  return {
    startKey,
    endKey,
    rangeStartIso: startBounds.start,
    rangeEndIso: endBounds.end,
    periodLabel: startKey === endKey ? startKey : `${startKey} To ${endKey}`,
  };
}

async function loadVenueTokeData(sb, venueId, rangeStartIso, rangeEndIso) {
  const [dealersRes, tablesRes, rotationsRes, staffRes, timeEntries, savedRuns] = await Promise.all([
    sb
      .from('commander_dealers')
      .select('id, name, employee_id, is_active, current_status, skill_level, user_id')
      .eq('venue_id', venueId)
      .order('name', { ascending: true })
      .limit(500),
    sb
      .from('commander_tables')
      .select('id, table_number, game_type, stakes, status, tournament_id')
      .eq('venue_id', venueId)
      .limit(500),
    readAllPages(
      () => sb
        .from('commander_dealer_rotations')
        .select('id, dealer_id, dealer_name, table_id, table_number, started_at, ended_at')
        .eq('venue_id', venueId)
        .gte('started_at', rangeStartIso)
        .lt('started_at', rangeEndIso),
      { maxRows: 50000 }
    ).then((r) => ({ data: sortRows(r.rows, [['started_at', 'desc']]), error: null }), (error) => ({ data: null, error })),
    sb
      .from('commander_staff')
      .select('id, display_name, role')
      .eq('venue_id', venueId)
      .limit(500),
    fetchTimeClockEntries(sb, venueId, rangeStartIso, rangeEndIso),
    fetchSavedTokeRuns(sb, venueId),
  ]);

  if (dealersRes.error) throw dealersRes.error;
  if (tablesRes.error && !isMissingRelationOrColumnError(tablesRes.error)) {
    throw tablesRes.error;
  }
  if (rotationsRes.error) throw rotationsRes.error;

  const dealers = Array.isArray(dealersRes.data) ? dealersRes.data : [];
  const tables = Array.isArray(tablesRes.data) ? tablesRes.data : [];
  const rotations = Array.isArray(rotationsRes.data) ? rotationsRes.data : [];
  const staffRows = Array.isArray(staffRes.data) ? staffRes.data : [];

  const tableById = new Map();
  const tableByNumber = new Map();
  for (const t of tables) {
    if (t?.id) tableById.set(String(t.id), t);
    if (t?.table_number !== null && t?.table_number !== undefined) {
      tableByNumber.set(String(t.table_number), t);
    }
  }

  // Aggregate hours by staff_id and by normalized staff display_name
  const staffById = new Map(staffRows.map((s) => [String(s.id), s]));
  const hoursByStaffId = new Map();
  const hoursByName = new Map();

  for (const entry of timeEntries) {
    const hrs = computeEntryHours(entry);
    if (hrs <= 0) continue;
    if (entry.staff_id) {
      const sid = String(entry.staff_id);
      hoursByStaffId.set(sid, round2((hoursByStaffId.get(sid) || 0) + hrs));
      const matchedStaff = staffById.get(sid);
      if (matchedStaff?.display_name) {
        const key = normalizeNameKey(matchedStaff.display_name);
        hoursByName.set(key, round2((hoursByName.get(key) || 0) + hrs));
      }
    }
  }

  // Build dealer map from roster + any historical dealer appearing in rotations
  const dealerMap = new Map();
  for (const d of dealers) {
    const idKey = String(d.id);
    const matchedHours = hoursByStaffId.get(idKey)
      ?? hoursByName.get(normalizeNameKey(d.name))
      ?? 0;
    const overtimeHours = matchedHours > 40 ? round2(matchedHours - 40) : 0;
    const regularHours = round2(Math.max(0, matchedHours - overtimeHours));

    dealerMap.set(idKey, {
      dealer_id: idKey,
      dealer_name: String(d.name || 'Unknown Dealer').trim(),
      name: String(d.name || 'Unknown Dealer').trim(),
      employee_id: d.employee_id ? String(d.employee_id).trim() : '',
      is_active: d.is_active !== false,
      current_status: d.current_status || 'available',
      cash_downs: 0,
      tournament_downs: 0,
      total_downs: 0,
      hours_worked: round2(matchedHours),
      regular_hours: regularHours,
      overtime_hours: overtimeHours,
    });
  }

  for (const rot of rotations) {
    const did = rot?.dealer_id ? String(rot.dealer_id) : '';
    if (!did) continue;

    if (!dealerMap.has(did)) {
      const fallbackName = String(rot.dealer_name || 'Unknown Dealer').trim();
      const matchedHours = hoursByStaffId.get(did)
        ?? hoursByName.get(normalizeNameKey(fallbackName))
        ?? 0;
      const overtimeHours = matchedHours > 40 ? round2(matchedHours - 40) : 0;
      const regularHours = round2(Math.max(0, matchedHours - overtimeHours));

      dealerMap.set(did, {
        dealer_id: did,
        dealer_name: fallbackName,
        name: fallbackName,
        employee_id: '',
        is_active: false,
        current_status: 'off_duty',
        cash_downs: 0,
        tournament_downs: 0,
        total_downs: 0,
        hours_worked: round2(matchedHours),
        regular_hours: regularHours,
        overtime_hours: overtimeHours,
      });
    }

    const row = dealerMap.get(did);
    const tbl = (rot.table_id && tableById.get(String(rot.table_id)))
      || (rot.table_number != null && tableByNumber.get(String(rot.table_number)))
      || null;

    const isTournament = Boolean(
      tbl?.tournament_id
      || /tournament|mtt|sng/i.test(String(tbl?.game_type || ''))
    );

    if (isTournament) {
      row.tournament_downs += 1;
    } else {
      row.cash_downs += 1;
    }
    row.total_downs = row.cash_downs + row.tournament_downs;
  }

  const dealerRows = [...dealerMap.values()]
    .filter((d) => d.is_active || d.total_downs > 0 || d.hours_worked > 0)
    .sort((a, b) => {
      if (b.total_downs !== a.total_downs) return b.total_downs - a.total_downs;
      return a.dealer_name.localeCompare(b.dealer_name);
    });

  const dealerUserById = new Map(
    dealers.filter((d) => d?.id && d?.user_id).map((d) => [String(d.id), String(d.user_id)])
  );
  const rosterNames = dealers.map((d) => normalizeNameKey(d.name));

  return {
    dealerRows,
    savedRuns,
    dealerUserById,
    rosterNames,
  };
}

/**
 * 2026-12-10 route audit (CMD-J). GET answered every staff role with every
 * dealer's hours, downs, employee id and every saved toke run (each dealer's
 * payout), because the Time Clock page opens the Toke Pool for every role.
 * Owner, manager and admin (the roles that finalize a pool and the only roles
 * the Dealers page opens for) keep the whole room. Anyone else sees only the
 * dealer row that is theirs: matched by the dealer id, the dealer's linked
 * account, or a display name that exactly one dealer on the roster carries.
 * A floor or cage session that is not a dealer sees no dealer rows.
 */
export function ownTokeDealerIds(staff, dealerRows, dealerUserById, rosterNames) {
  const ids = new Set();
  if (!staff || staff === true) return ids;
  const accountIds = [staff.linked_user_id, staff.user_id].filter(Boolean).map(String);
  const nameKey = normalizeNameKey(staff.display_name || staff.name || '');
  const nameIsUnique = nameKey && rosterNames.filter((n) => n === nameKey).length === 1;
  for (const row of dealerRows) {
    const did = String(row.dealer_id);
    if (staff.id && did === String(staff.id)) ids.add(did);
    else if (accountIds.length && accountIds.includes(dealerUserById.get(did))) ids.add(did);
    else if (nameIsUnique && normalizeNameKey(row.dealer_name) === nameKey) ids.add(did);
  }
  return ids;
}

export function ownTokeView(staff, { dealerRows, savedRuns, dealerUserById, rosterNames }) {
  const mine = ownTokeDealerIds(staff, dealerRows, dealerUserById, rosterNames);
  return {
    dealerRows: dealerRows.filter((d) => mine.has(String(d.dealer_id))),
    savedRuns: savedRuns.map((run) => {
      const ownRows = (run.rows || []).filter((r) => mine.has(String(r?.dealer_id)));
      const myPayout = round2(ownRows.reduce((acc, r) => acc + (Number(r?.total_payout) || 0), 0));
      const {
        cash_toke_pool: _stripCashPool,
        tournament_staff_pool: _stripTournPool,
        total_pool: _stripTotalPool,
        distributed_total: _stripDistTotal,
        dealer_count: _stripDealerCount,
        total_cash_downs: _stripCashDowns,
        total_tournament_downs: _stripTournDowns,
        total_downs: _stripTotalDowns,
        ...safeRun
      } = run;
      return {
        ...safeRun,
        notes: '',
        my_payout: myPayout,
        rows: ownRows,
      };
    }),
  };
}

// Auth: STAFF - requires valid staff session (GET via guardStaff, POST via guardWriteStaff)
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

      const staff = await guardStaff(req, res);
      if (!staff) return;

      const venueId = req.query?.venue_id || staff.venue_id;
      if (!venueId) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_VENUE', message: 'Venue ID Is Required' },
        });
      }

      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Dealer Toke Pool')) return;

      const sb = getSupabase();
      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
      const window = resolveDateWindow(req.query, timeZone, rolloverHour);
      if (window.error) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_DATE', message: window.error },
        });
      }

      const loaded = await loadVenueTokeData(
        sb,
        venueId,
        window.rangeStartIso,
        window.rangeEndIso
      );
      const fullView = hasRole(staff, [...MANAGER_ROLES, ...CASHIER_ROLES]);
      const { dealerRows, savedRuns } = fullView ? loaded : ownTokeView(staff, loaded);

      const totalCashDowns = dealerRows.reduce((s, d) => s + d.cash_downs, 0);
      const totalTournamentDowns = dealerRows.reduce((s, d) => s + d.tournament_downs, 0);
      const totalDowns = totalCashDowns + totalTournamentDowns;
      const totalHours = round2(dealerRows.reduce((s, d) => s + d.hours_worked, 0));

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          business_date: window.startKey,
          start_date: window.startKey,
          end_date: window.endKey,
          period_label: window.periodLabel,
          time_zone: timeZone,
          view: fullView ? 'all' : 'own',
          dealers: dealerRows,
          summary: {
            dealer_count: dealerRows.length,
            active_down_dealers: dealerRows.filter((d) => d.total_downs > 0).length,
            total_cash_downs: totalCashDowns,
            total_tournament_downs: totalTournamentDowns,
            total_downs: totalDowns,
            total_hours: totalHours,
          },
          saved_runs: savedRuns,
        },
      });
    }

    // POST: compute cent-accurate split, log audit record, return rows + ADP/Gusto CSVs
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardWriteStaff(req, res);
    if (!staff) return;
    // Finalizing a toke pool writes a payroll record: owner/manager only. Any
    // staff session (a dealer included) could finalize one.
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Finalizing The Toke Pool')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = body.venue_id || req.query?.venue_id || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Venue ID Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Dealer Toke Pool')) return;

    const rawCashPool = body.cash_toke_pool ?? 0;
    const rawTournamentPool = body.tournament_staff_pool ?? 0;
    const cashTokePool = Number(rawCashPool);
    const tournamentStaffPool = Number(rawTournamentPool);

    if (!Number.isFinite(cashTokePool) || cashTokePool < 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_POOL', message: 'Cash Toke Pool Must Be Zero Or Greater' },
      });
    }
    if (!Number.isFinite(tournamentStaffPool) || tournamentStaffPool < 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_POOL', message: 'Tournament Staff Pool Must Be Zero Or Greater' },
      });
    }

    const sb = getSupabase();
    if (await refuseIfDayClosed(sb, res, venueId)) return;

    const rawIdemKey = req.headers?.['x-idempotency-key'] ?? body.idempotency_key;
    let idemKey = null;
    if (rawIdemKey !== undefined && rawIdemKey !== null && String(rawIdemKey).trim() !== '') {
      const trimmedIdem = String(rawIdemKey).trim();
      if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(trimmedIdem)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_IDEMPOTENCY_KEY', message: 'Invalid Idempotency Key Format' },
        });
      }
      idemKey = trimmedIdem;
    }

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const window = resolveDateWindow(body, timeZone, rolloverHour);
    if (window.error) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DATE', message: window.error },
      });
    }

    if (idemKey) {
      const { data: priorRuns, error: priorErr } = await sb
        .from('commander_audit_logs')
        .select('id, created_at, new_values, metadata')
        .eq('venue_id', venueId)
        .eq('action', TOKE_POOL_ACTION)
        .eq('metadata->>idempotency_key', idemKey)
        .limit(1);
      if (priorErr) {
        return res.status(503).json({
          success: false,
          error: { code: 'IDEMPOTENCY_UNAVAILABLE', message: 'Unable To Verify Idempotency Key' },
        });
      }
      const prior = Array.isArray(priorRuns) ? priorRuns[0] : null;
      if (prior) {
        const pv = prior.new_values && typeof prior.new_values === 'object' ? prior.new_values : {};
        const samePayload =
          String(pv.start_date || '') === String(window.startKey) &&
          String(pv.end_date || '') === String(window.endKey) &&
          toCents(pv.cash_toke_pool) === toCents(cashTokePool) &&
          toCents(pv.tournament_staff_pool) === toCents(tournamentStaffPool);
        if (!samePayload) {
          return res.status(409).json({
            success: false,
            error: {
              code: 'IDEMPOTENCY_CONFLICT',
              message: 'Idempotency Key Already Used With Different Toke Pool Parameters',
            },
          });
        }
        const savedRows = Array.isArray(pv.rows) ? pv.rows : [];
        return res.status(200).json({
          success: true,
          replayed: true,
          data: {
            run_id: prior.id,
            replayed: true,
            venue_id: venueId,
            business_date: window.startKey,
            start_date: window.startKey,
            end_date: window.endKey,
            period_label: pv.period_label || window.periodLabel,
            rows: savedRows,
            summary: {
              dealer_count: Number(pv.dealer_count) || savedRows.length,
              total_cash_downs: Number(pv.total_cash_downs) || 0,
              total_tournament_downs: Number(pv.total_tournament_downs) || 0,
              total_downs: Number(pv.total_downs) || 0,
              cash_toke_pool: Number(pv.cash_toke_pool) || 0,
              tournament_staff_pool: Number(pv.tournament_staff_pool) || 0,
              total_pool: Number(pv.total_pool) || 0,
              distributed_total: Number(pv.distributed_total) || 0,
              reconciled: true,
            },
            adp_csv: buildPayrollCsv(savedRows, 'adp', pv.period_label || window.periodLabel),
            gusto_csv: buildPayrollCsv(savedRows, 'gusto', pv.period_label || window.periodLabel),
            finalized_at: prior.created_at || new Date().toISOString(),
          },
        });
      }
    }

    const { dealerRows } = await loadVenueTokeData(
      sb,
      venueId,
      window.rangeStartIso,
      window.rangeEndIso
    );

    // Optional per-dealer down overrides from request body (validated non-negative)
    const overrideMap = new Map();
    if (Array.isArray(body.dealers)) {
      for (const item of body.dealers) {
        if (!item) continue;
        const key = String(item.dealer_id ?? item.id ?? '');
        if (!key) continue;
        overrideMap.set(key, item);
      }
    }

    const effectiveDealers = dealerRows.map((d) => {
      const ov = overrideMap.get(String(d.dealer_id));
      if (!ov) return d;
      const cashDowns = ov.cash_downs !== undefined && Number.isFinite(Number(ov.cash_downs))
        ? Math.max(0, Number(ov.cash_downs))
        : d.cash_downs;
      const tournDowns = ov.tournament_downs !== undefined && Number.isFinite(Number(ov.tournament_downs))
        ? Math.max(0, Number(ov.tournament_downs))
        : d.tournament_downs;
      return {
        ...d,
        cash_downs: cashDowns,
        tournament_downs: tournDowns,
        total_downs: round2(cashDowns + tournDowns),
      };
    });

    const distribution = calculateTokeDistribution({
      dealers: effectiveDealers,
      cashTokePool,
      tournamentStaffPool,
    });

    const adpCsv = buildPayrollCsv(distribution.rows, 'adp', window.periodLabel);
    const gustoCsv = buildPayrollCsv(distribution.rows, 'gusto', window.periodLabel);
    const cleanNotes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';

    const actor = await resolveAuditActor(sb, staff);
    const auditId = await logAction(
      { action: TOKE_POOL_ACTION, category: TOKE_POOL_CATEGORY },
      {
        venueId,
        staffId: actor.staffId,
        userId: actor.userId,
        actorType: 'staff',
        targetType: 'toke_pool',
        targetId: `${venueId}:${window.startKey}:${window.endKey}`,
        changes: {
          business_date: window.startKey,
          start_date: window.startKey,
          end_date: window.endKey,
          period_label: window.periodLabel,
          cash_toke_pool: distribution.summary.cash_toke_pool,
          tournament_staff_pool: distribution.summary.tournament_staff_pool,
          total_pool: distribution.summary.total_pool,
          distributed_total: distribution.summary.distributed_total,
          dealer_count: distribution.summary.dealer_count,
          total_cash_downs: distribution.summary.total_cash_downs,
          total_tournament_downs: distribution.summary.total_tournament_downs,
          total_downs: distribution.summary.total_downs,
          notes: cleanNotes || null,
          rows: distribution.rows,
        },
        metadata: {
          actor_name: staff.display_name || staff.name || 'Staff',
          actor_role: staff.role || 'staff',
          period_label: window.periodLabel,
          cash_toke_pool: distribution.summary.cash_toke_pool,
          tournament_staff_pool: distribution.summary.tournament_staff_pool,
          total_pool: distribution.summary.total_pool,
          reconciled: distribution.summary.reconciled,
          ...(idemKey ? { idempotency_key: idemKey } : {}),
        },
        req,
      }
    );

    return res.status(200).json({
      success: true,
      data: {
        run_id: auditId || null,
        venue_id: venueId,
        business_date: window.startKey,
        start_date: window.startKey,
        end_date: window.endKey,
        period_label: window.periodLabel,
        rows: distribution.rows,
        summary: distribution.summary,
        adp_csv: adpCsv,
        gusto_csv: gustoCsv,
        finalized_at: new Date().toISOString(),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[TokePool] Error reporting warning:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[TokePool API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Process Dealer Toke Pool' },
      });
    }
  }
}
