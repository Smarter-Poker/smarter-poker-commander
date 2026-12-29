/**
 * Card Time Adjustments Report API
 * GET /api/commander/reports/card-time-adjustments?venue_id=X&date=YYYY-MM-DD|today&range=today|7d|30d|custom&start_date=&end_date=&kind=all|manual|reversal|adjustment&actor=&actor_id=&limit=500&export=1&format=csv
 *
 * Manager-only venue-scoped audit report of commander_card_time_receipts:
 * manual additions, manual deductions, manager reversals, and cashier/system
 * balance changes with DB-level kind pushdown, deterministic newest-first
 * pagination, batched member enrichment, reconciled summary totals, and per-staff breakdown.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  addDaysToKey,
  businessDateKey,
  businessDayRange,
  isDateKey,
} from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { READ_PAGE_SIZE, sortRows } from '../../../src/lib/commander/pagedRead';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { csvSafeCell } from '../../../src/lib/commander/csvSafe';

const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 2000;
export const MAX_SCAN_ROWS = 10000;
export const DEFAULT_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES = 240;
const MEMBER_CHUNK_SIZE = 200;
const ALLOWED_KINDS = new Set(['all', 'manual', 'reversal', 'adjustment', 'balance_change']);

const CSV_HEADERS = [
  'Timestamp',
  'Member',
  'Card Number',
  'Before Minutes',
  'After Minutes',
  'Delta Minutes',
  'Formatted Change',
  'Kind',
  'Reason',
  'Staff',
  'Status',
  'Estimated Value ($)',
  'High Value Flag',
];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/card-time-adjustments');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function firstParam(val) {
  if (Array.isArray(val)) return val[0];
  return val;
}

function parseLimit(raw, { isExport = false } = {}) {
  const cap = isExport ? MAX_SCAN_ROWS : MAX_LIMIT;
  const fallback = isExport ? MAX_SCAN_ROWS : DEFAULT_LIMIT;
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, cap);
}

/**
 * Resolve business-day date window using venue timezone and rollover hour.
 * Supports: date (today case-insensitive or YYYY-MM-DD), range (today, 7d/week,
 * 30d/month, 90d/quarter, custom), and start_date/end_date (plus start/end,
 * from/to, and startDate/endDate aliases).
 */
export function resolveCardTimeDateWindow(query = {}, timeZone, rolloverHour = 0, now = new Date()) {
  const todayKey = businessDateKey(now, timeZone, rolloverHour);
  if (!isDateKey(todayKey)) return null;

  const rawRange = String(firstParam(query.range) || '').trim().toLowerCase();
  const rawDate = String(firstParam(query.date) || '').trim();
  const rawDateLower = rawDate.toLowerCase();
  const rawStart = String(
    firstParam(query.start_date)
    || firstParam(query.start)
    || firstParam(query.from)
    || firstParam(query.startDate)
    || '',
  ).trim();
  const rawEnd = String(
    firstParam(query.end_date)
    || firstParam(query.end)
    || firstParam(query.to)
    || firstParam(query.endDate)
    || '',
  ).trim();

  let startKey = '';
  let endKey = '';

  if (rawRange === 'custom' || (!rawRange && (rawStart || rawEnd))) {
    if (!isDateKey(rawStart) || !isDateKey(rawEnd) || rawStart > rawEnd) return null;
    startKey = rawStart;
    endKey = rawEnd;
  } else if (rawRange === '7d' || rawRange === 'week') {
    startKey = addDaysToKey(todayKey, -6);
    endKey = todayKey;
  } else if (rawRange === '30d' || rawRange === 'month') {
    startKey = addDaysToKey(todayKey, -29);
    endKey = todayKey;
  } else if (rawRange === '90d' || rawRange === 'quarter') {
    startKey = addDaysToKey(todayKey, -89);
    endKey = todayKey;
  } else if (rawRange === '' || rawRange === 'today') {
    if (rawDate && rawDateLower !== 'today' && !isDateKey(rawDate)) return null;
    const key = isDateKey(rawDate) ? rawDate : todayKey;
    startKey = key;
    endKey = key;
  } else {
    return null;
  }

  const firstDay = businessDayRange(startKey, timeZone, rolloverHour);
  const lastDay = businessDayRange(endKey, timeZone, rolloverHour);
  if (!firstDay || !lastDay) return null;

  const endExclusiveMs = new Date(lastDay.end).getTime();
  if (!Number.isFinite(endExclusiveMs)) return null;

  return {
    startKey,
    endKey,
    startIso: firstDay.start,
    endExclusiveIso: lastDay.end,
    endInclusiveIso: new Date(endExclusiveMs - 1).toISOString(),
  };
}

function applyKindFilter(query, filterKind) {
  if (filterKind === 'manual') return query.eq('kind', 'manual');
  if (filterKind === 'reversal') return query.eq('kind', 'reversal');
  if (filterKind === 'adjustment') return query.in('kind', ['adjustment', 'balance_change']);
  if (filterKind === 'balance_change') return query.eq('kind', 'balance_change');
  return query;
}

function matchesKindFilter(rowKind, filterKind) {
  if (filterKind === 'all') return true;
  if (filterKind === 'adjustment') {
    return rowKind === 'adjustment' || rowKind === 'balance_change';
  }
  return rowKind === filterKind;
}

/**
 * Deterministic newest-first pagination (created_at DESC, id DESC) in
 * PostgREST-safe chunks (<= 1,000 rows/request) up to `maxRows`.
 * If a high-volume venue exceeds `maxRows`, the newest entries are always
 * preserved deterministically rather than an arbitrary UUID-ordered slice.
 */
export async function readNewestReceipts(buildQuery, { maxRows = MAX_SCAN_ROWS, pageSize = READ_PAGE_SIZE } = {}) {
  const size = Math.max(1, Math.min(READ_PAGE_SIZE, Math.floor(Number(pageSize) || READ_PAGE_SIZE)));
  const ceiling = Number.isFinite(Number(maxRows)) && Number(maxRows) > 0
    ? Math.floor(Number(maxRows))
    : MAX_SCAN_ROWS;
  const rows = [];
  const seenIds = new Set();
  let offset = 0;

  for (;;) {
    const { data, error } = await buildQuery()
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + size - 1);
    if (error) throw error;

    const page = Array.isArray(data) ? data : [];
    for (const row of page) {
      const key = row?.id !== null && row?.id !== undefined ? String(row.id) : null;
      if (key !== null && seenIds.has(key)) continue;
      if (rows.length >= ceiling) {
        return { rows, scanCapped: true };
      }
      if (key !== null) seenIds.add(key);
      rows.push(row);
    }

    if (page.length < size) {
      return { rows, scanCapped: false };
    }
    offset += size;
  }
}

function normalizeActorId(value) {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed || null;
}

export function resolveCardTimePricingSettings(settingsRow) {
  const rawRate = Number(settingsRow?.time_billing_rate);
  const hourlyRate = Number.isFinite(rawRate) && rawRate > 0
    ? Math.round((rawRate + Number.EPSILON) * 100) / 100
    : null;

  const tcConfig = settingsRow?.desk_customization?.tc_config;
  const rawThreshold = settingsRow?.manual_time_manager_threshold_minutes
    ?? tcConfig?.manual_time_manager_threshold_minutes
    ?? settingsRow?.desk_customization?.manual_time_manager_threshold_minutes;
  const parsedThreshold = Number(rawThreshold);
  const managerThreshold = Number.isFinite(parsedThreshold) && parsedThreshold > 0
    ? Math.round(parsedThreshold)
    : DEFAULT_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES;

  return { hourlyRate, managerThreshold };
}

export function estimateCardTimeDollarValue(minutes, hourlyRate) {
  if (!(hourlyRate > 0)) return null;
  const mins = Number(minutes) || 0;
  const value = Math.round(((mins / 60) * hourlyRate) * 100) / 100;
  return Object.is(value, -0) ? 0 : value;
}

function formatEstimatedValueCsv(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '';
  return Number(value).toFixed(2);
}

function aggregateStaffBuckets(rows, { hourlyRate = null, managerThreshold = DEFAULT_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES } = {}) {
  const staffBuckets = new Map();

  for (const row of rows) {
    const beforeMin = Number(row.before_minutes) || 0;
    const afterMin = Number(row.after_minutes) || 0;
    const delta = afterMin - beforeMin;
    const actorId = normalizeActorId(row.actor_id);
    const actorName = String(row.actor_name || '').trim() || 'System';
    const staffKey = actorId ? `id:${actorId}` : `name:${actorName}`;

    let bucket = staffBuckets.get(staffKey);
    if (!bucket) {
      bucket = {
        actor_id: actorId,
        actor_name: actorName,
        count: 0,
        manual_added_minutes: 0,
        manual_deducted_minutes: 0,
        system_net_minutes: 0,
        added_minutes: 0,
        deducted_minutes: 0,
        reversed_minutes: 0,
        net_minutes: 0,
        estimated_value_net: null,
        high_value_count: 0,
      };
      staffBuckets.set(staffKey, bucket);
    } else if (bucket.actor_name === 'System' && actorName !== 'System') {
      bucket.actor_name = actorName;
    }

    bucket.count += 1;
    bucket.net_minutes += delta;
    if (Math.abs(delta) >= managerThreshold) {
      bucket.high_value_count += 1;
    }
    if (row.kind === 'manual') {
      if (delta > 0) {
        bucket.manual_added_minutes += delta;
        bucket.added_minutes += delta;
      } else if (delta < 0) {
        bucket.manual_deducted_minutes += Math.abs(delta);
        bucket.deducted_minutes += Math.abs(delta);
      }
    } else if (row.kind === 'reversal') {
      bucket.reversed_minutes += Math.abs(delta);
    } else {
      bucket.system_net_minutes += delta;
      if (delta > 0) {
        bucket.added_minutes += delta;
      } else if (delta < 0) {
        bucket.deducted_minutes += Math.abs(delta);
      }
    }
  }

  for (const bucket of staffBuckets.values()) {
    bucket.estimated_value_net = estimateCardTimeDollarValue(bucket.net_minutes, hourlyRate);
  }

  return Array.from(staffBuckets.values()).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    const aActivity = a.added_minutes + a.deducted_minutes + a.reversed_minutes;
    const bActivity = b.added_minutes + b.deducted_minutes + b.reversed_minutes;
    if (bActivity !== aActivity) return bActivity - aActivity;
    const nameCmp = a.actor_name.localeCompare(b.actor_name);
    if (nameCmp !== 0) return nameCmp;
    return String(a.actor_id || '').localeCompare(String(b.actor_id || ''));
  });
}

function formatMemberName(member) {
  if (!member) return 'Unknown Member';
  const full = `${String(member.first_name || '').trim()} ${String(member.last_name || '').trim()}`.trim();
  return full || 'Unknown Member';
}

function formatSignedMinutes(value) {
  const n = Math.round(Number(value) || 0);
  if (n > 0) return `+${n}m`;
  if (n < 0) return `${n}m`;
  return '0m';
}

function formatKindLabel(kind) {
  const k = String(kind || '').toLowerCase();
  if (k === 'manual') return 'Manual';
  if (k === 'reversal') return 'Reversal';
  if (k === 'adjustment' || k === 'balance_change') return 'Cashier / System';
  return 'Adjustment';
}

function formatCsvTimestamp(stamp, timeZone) {
  if (!stamp) return '--';
  const d = new Date(stamp);
  if (Number.isNaN(d.getTime())) return '--';
  try {
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      ...(timeZone ? { timeZone } : {}),
    });
  } catch {
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Card Time Adjustments Report')) return;

    const staffVenueId = staff?.venue_id;
    if (staffVenueId === undefined || staffVenueId === null || staffVenueId === '') {
      return res.status(403).json({
        success: false,
        error: { code: 'NO_VENUE', message: 'Venue Assignment Required' },
      });
    }

    const requestedVenueId = firstParam(req.query.venue_id);
    if (requestedVenueId !== undefined && requestedVenueId !== null && String(requestedVenueId).trim() !== '') {
      if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Card Time Adjustments Report')) return;
    }

    // Always scope reads strictly to the verified staff session venue.
    const venueId = staffVenueId;

    const rawKind = String(firstParam(req.query.kind) || 'all').trim().toLowerCase() || 'all';
    if (!ALLOWED_KINDS.has(rawKind)) {
      return res.status(400).json({ success: false, error: 'Invalid Adjustment Kind' });
    }

    const actorFilter = String(firstParam(req.query.actor) || '').trim();
    const actorFilterLower = actorFilter.toLowerCase();
    const actorIdFilter = String(firstParam(req.query.actor_id) || '').trim();
    const actorNameExactFilter = String(firstParam(req.query.actor_name) || '').trim();
    const actorNameExactLower = actorNameExactFilter.toLowerCase();
    const rawExport = String(firstParam(req.query.export) || '').trim().toLowerCase();
    const rawFormat = String(firstParam(req.query.format) || '').trim().toLowerCase();
    const isExport = rawExport === '1' || rawExport === 'true' || rawFormat === 'csv';
    const limit = parseLimit(firstParam(req.query.limit), { isExport });

    const db = getSupabase();
    const [businessCtx, settingsRes] = await Promise.all([
      fetchVenueBusinessContext(db, venueId),
      db
        .from('commander_venue_settings')
        .select('*')
        .eq('venue_id', venueId)
        .maybeSingle()
        .then((r) => r, () => ({ data: null, error: null })),
    ]);
    const { timeZone, rolloverHour } = businessCtx;
    if (settingsRes?.error) {
      console.warn('[reports/card-time-adjustments] venue settings lookup warning:', settingsRes.error.message || settingsRes.error);
    }
    const { hourlyRate, managerThreshold } = resolveCardTimePricingSettings(settingsRes?.data || null);

    const window = resolveCardTimeDateWindow(req.query, timeZone, rolloverHour);
    if (!window) {
      return res.status(400).json({ success: false, error: 'Invalid Date Range' });
    }

    const { rows: windowRows, scanCapped: readScanCapped } = await readNewestReceipts(
      () => applyKindFilter(
        db
          .from('commander_card_time_receipts')
          .select('id, venue_id, member_id, member_number, before_minutes, after_minutes, actor_id, actor_name, reason, kind, operation_id, reverses_id, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', window.startIso)
          .lt('created_at', window.endExclusiveIso),
        rawKind,
      ),
      { maxRows: MAX_SCAN_ROWS, pageSize: READ_PAGE_SIZE },
    );

    const kindWindowRows = sortRows(Array.isArray(windowRows) ? windowRows : [], [
      ['created_at', 'desc'],
      ['id', 'desc'],
    ]).filter((row) => matchesKindFilter(row.kind, rawKind));

    // Preserve the full date+kind staff list so UI filter chips remain selectable
    // after narrowing to a single staff member.
    const availableStaff = aggregateStaffBuckets(kindWindowRows, { hourlyRate, managerThreshold });

    const filteredRows = kindWindowRows.filter((row) => {
      const rowActorId = normalizeActorId(row.actor_id);
      const displayActor = String(row.actor_name || '').trim() || 'System';
      if (actorIdFilter) {
        if (actorIdFilter === '__null__') {
          if (rowActorId !== null) return false;
        } else if (rowActorId !== actorIdFilter) {
          return false;
        }
      }
      if (actorNameExactLower && displayActor.toLowerCase() !== actorNameExactLower) {
        return false;
      }
      if (actorFilterLower && !displayActor.toLowerCase().includes(actorFilterLower)) {
        return false;
      }
      return true;
    });

    const summary = {
      total_count: filteredRows.length,
      manual_add_count: 0,
      manual_add_minutes: 0,
      manual_deduct_count: 0,
      manual_deduct_minutes: 0,
      reversal_count: 0,
      reversal_minutes: 0,
      reversal_net_minutes: 0,
      net_manual_minutes: 0,
      system_adjustment_count: 0,
      system_added_minutes: 0,
      system_deducted_minutes: 0,
      system_net_minutes: 0,
      total_added_minutes: 0,
      total_deducted_minutes: 0,
      total_net_minutes: 0,
      hourly_rate: hourlyRate,
      manager_threshold_minutes: managerThreshold,
      estimated_value_added: null,
      estimated_value_deducted: null,
      estimated_value_net: null,
      high_value_count: 0,
    };

    for (const row of filteredRows) {
      const beforeMin = Number(row.before_minutes) || 0;
      const afterMin = Number(row.after_minutes) || 0;
      const delta = afterMin - beforeMin;

      summary.total_net_minutes += delta;
      if (Math.abs(delta) >= managerThreshold) {
        summary.high_value_count += 1;
      }
      if (row.kind === 'manual') {
        if (delta > 0) {
          summary.manual_add_count += 1;
          summary.manual_add_minutes += delta;
          summary.total_added_minutes += delta;
        } else if (delta < 0) {
          summary.manual_deduct_count += 1;
          summary.manual_deduct_minutes += Math.abs(delta);
          summary.total_deducted_minutes += Math.abs(delta);
        }
        summary.net_manual_minutes += delta;
      } else if (row.kind === 'reversal') {
        summary.reversal_count += 1;
        summary.reversal_minutes += Math.abs(delta);
        summary.reversal_net_minutes += delta;
        summary.net_manual_minutes += delta;
      } else {
        summary.system_adjustment_count += 1;
        summary.system_net_minutes += delta;
        if (delta > 0) {
          summary.system_added_minutes += delta;
          summary.total_added_minutes += delta;
        } else if (delta < 0) {
          summary.system_deducted_minutes += Math.abs(delta);
          summary.total_deducted_minutes += Math.abs(delta);
        }
      }
    }

    summary.estimated_value_added = estimateCardTimeDollarValue(summary.total_added_minutes, hourlyRate);
    summary.estimated_value_deducted = estimateCardTimeDollarValue(summary.total_deducted_minutes, hourlyRate);
    summary.estimated_value_net = estimateCardTimeDollarValue(summary.total_net_minutes, hourlyRate);

    const byStaff = aggregateStaffBuckets(filteredRows, { hourlyRate, managerThreshold });
    const pageRows = filteredRows.slice(0, limit);

    // Track reversals already visible in the window, then check the venue for any
    // reversals recorded outside the window or excluded by kind/actor filters.
    const reversedIdSet = new Set();
    for (const row of kindWindowRows) {
      if (row.reverses_id) reversedIdSet.add(String(row.reverses_id));
    }

    const uncheckedReceiptIds = pageRows
      .map((r) => r.id)
      .filter((id) => Boolean(id) && !reversedIdSet.has(String(id)));

    for (let i = 0; i < uncheckedReceiptIds.length; i += MEMBER_CHUNK_SIZE) {
      const chunk = uncheckedReceiptIds.slice(i, i + MEMBER_CHUNK_SIZE);
      const { data: revRows, error: revErr } = await db
        .from('commander_card_time_receipts')
        .select('id, reverses_id')
        .eq('venue_id', venueId)
        .in('reverses_id', chunk);
      if (revErr) {
        console.warn('[reports/card-time-adjustments] reversal lookup warning:', revErr.message || revErr);
      } else {
        for (const rev of revRows || []) {
          if (rev.reverses_id) reversedIdSet.add(String(rev.reverses_id));
        }
      }
    }

    // Batched member lookup (no N+1 queries).
    const memberIds = [...new Set(pageRows.map((r) => r.member_id).filter(Boolean))];
    const memberMap = new Map();
    for (let i = 0; i < memberIds.length; i += MEMBER_CHUNK_SIZE) {
      const chunk = memberIds.slice(i, i + MEMBER_CHUNK_SIZE);
      const { data: members, error: membersErr } = await db
        .from('commander_members')
        .select('id, first_name, last_name, member_number')
        .eq('venue_id', venueId)
        .in('id', chunk);
      if (membersErr) {
        console.warn('[reports/card-time-adjustments] member lookup warning:', membersErr.message || membersErr);
      } else {
        for (const member of members || []) {
          memberMap.set(String(member.id), member);
        }
      }
    }

    const receipts = pageRows.map((row) => {
      const beforeMin = Number(row.before_minutes) || 0;
      const afterMin = Number(row.after_minutes) || 0;
      const delta = afterMin - beforeMin;
      const member = row.member_id ? memberMap.get(String(row.member_id)) : null;
      return {
        id: row.id,
        venue_id: row.venue_id,
        member_id: row.member_id,
        member_name: formatMemberName(member),
        member_number: row.member_number || member?.member_number || null,
        before_minutes: beforeMin,
        after_minutes: afterMin,
        delta_minutes: delta,
        estimated_value: estimateCardTimeDollarValue(delta, hourlyRate),
        is_high_value: Math.abs(delta) >= managerThreshold,
        actor_id: normalizeActorId(row.actor_id),
        actor_name: String(row.actor_name || '').trim() || 'System',
        reason: row.reason || '',
        kind: row.kind,
        operation_id: row.operation_id || null,
        reverses_id: row.reverses_id || null,
        is_reversed: reversedIdSet.has(String(row.id)),
        created_at: row.created_at,
      };
    });

    if (rawFormat === 'csv') {
      const csvRows = receipts.map((r) => {
        const statusLabel = r.is_reversed
          ? 'Reversed'
          : (r.kind === 'reversal' ? 'Reversal Entry' : 'Active');
        return [
          formatCsvTimestamp(r.created_at, timeZone),
          r.member_name || 'Unknown Member',
          r.member_number || '',
          String(r.before_minutes),
          String(r.after_minutes),
          String(Math.round(r.delta_minutes)),
          formatSignedMinutes(r.delta_minutes),
          formatKindLabel(r.kind),
          r.reason || '',
          r.actor_name || 'System',
          statusLabel,
          formatEstimatedValueCsv(r.estimated_value),
          r.is_high_value ? 'Yes' : 'No',
        ];
      });
      const csv = [CSV_HEADERS.map(csvSafeCell).join(','), ...csvRows.map((row) => row.map(csvSafeCell).join(','))].join('\n');
      const datePart = window.startKey === window.endKey
        ? window.startKey
        : `${window.startKey}-to-${window.endKey}`;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="manual-time-adjustments-${datePart}-${rawKind}.csv"`);
      return res.status(200).send(`\uFEFF${csv}`);
    }

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        date_range: {
          start_date: window.startKey,
          end_date: window.endKey,
          start: window.startIso,
          end: window.endInclusiveIso,
          timezone: timeZone,
          rollover_hour: rolloverHour,
        },
        filters: {
          kind: rawKind,
          actor: actorFilter,
          actor_id: actorIdFilter,
          limit,
          export: isExport,
        },
        summary,
        by_staff: byStaff,
        available_staff: availableStaff,
        receipts,
        total_matching: filteredRows.length,
        truncated: filteredRows.length > limit,
        scan_capped: Boolean(readScanCapped),
        scan_limit: MAX_SCAN_ROWS,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/card-time-adjustments:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
