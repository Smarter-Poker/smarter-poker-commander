/**
 * Card Time Adjustments Report API
 * GET /api/commander/reports/card-time-adjustments?venue_id=X&date=YYYY-MM-DD|today&range=today|7d|30d|custom&start_date=&end_date=&kind=all|manual|reversal|adjustment&actor=&limit=500
 *
 * Manager-only venue-scoped audit report of commander_card_time_receipts:
 * manual additions, manual deductions, manager reversals, and cashier/system
 * balance changes with batched member enrichment, summary totals, and per-staff breakdown.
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
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 2000;
const MAX_SCAN_ROWS = 10000;
const MEMBER_CHUNK_SIZE = 200;
const ALLOWED_KINDS = new Set(['all', 'manual', 'reversal', 'adjustment', 'balance_change']);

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

function parseLimit(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_LIMIT;
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_LIMIT;
  return Math.min(parsed, MAX_LIMIT);
}

/**
 * Resolve business-day date window using venue timezone and rollover hour.
 * Supports: date (today or YYYY-MM-DD), range (today, 7d/week, 30d/month, 90d/quarter, custom),
 * and start_date/end_date (or start/end aliases).
 */
export function resolveCardTimeDateWindow(query = {}, timeZone, rolloverHour = 0, now = new Date()) {
  const todayKey = businessDateKey(now, timeZone, rolloverHour);
  if (!isDateKey(todayKey)) return null;

  const rawRange = String(firstParam(query.range) || '').trim().toLowerCase();
  const rawDate = String(firstParam(query.date) || '').trim();
  const rawStart = String(firstParam(query.start_date) || firstParam(query.start) || '').trim();
  const rawEnd = String(firstParam(query.end_date) || firstParam(query.end) || '').trim();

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
    if (rawDate && rawDate !== 'today' && !isDateKey(rawDate)) return null;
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

function matchesKindFilter(rowKind, filterKind) {
  if (filterKind === 'all') return true;
  if (filterKind === 'adjustment') {
    return rowKind === 'adjustment' || rowKind === 'balance_change';
  }
  return rowKind === filterKind;
}

function formatMemberName(member) {
  if (!member) return 'Unknown Member';
  const full = `${String(member.first_name || '').trim()} ${String(member.last_name || '').trim()}`.trim();
  return full || 'Unknown Member';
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
    const limit = parseLimit(firstParam(req.query.limit));

    const db = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(db, venueId);
    const window = resolveCardTimeDateWindow(req.query, timeZone, rolloverHour);
    if (!window) {
      return res.status(400).json({ success: false, error: 'Invalid Date Range' });
    }

    const { rows: windowRows, truncated: readTruncated } = await readAllPages(
      () => db
        .from('commander_card_time_receipts')
        .select('id, venue_id, member_id, member_number, before_minutes, after_minutes, actor_id, actor_name, reason, kind, operation_id, reverses_id, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', window.startIso)
        .lt('created_at', window.endExclusiveIso),
      { maxRows: MAX_SCAN_ROWS },
    );

    const allWindowRows = sortRows(Array.isArray(windowRows) ? windowRows : [], [
      ['created_at', 'desc'],
      ['id', 'desc'],
    ]);

    const filteredRows = allWindowRows.filter((row) => {
      if (!matchesKindFilter(row.kind, rawKind)) return false;
      if (actorFilterLower) {
        const displayActor = String(row.actor_name || '').trim() || 'System';
        if (!displayActor.toLowerCase().includes(actorFilterLower)) return false;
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
      net_manual_minutes: 0,
    };

    const staffBuckets = new Map();

    for (const row of filteredRows) {
      const beforeMin = Number(row.before_minutes) || 0;
      const afterMin = Number(row.after_minutes) || 0;
      const delta = afterMin - beforeMin;
      const actorName = String(row.actor_name || '').trim() || 'System';

      if (row.kind === 'manual') {
        if (delta > 0) {
          summary.manual_add_count += 1;
          summary.manual_add_minutes += delta;
        } else if (delta < 0) {
          summary.manual_deduct_count += 1;
          summary.manual_deduct_minutes += Math.abs(delta);
        }
        summary.net_manual_minutes += delta;
      } else if (row.kind === 'reversal') {
        summary.reversal_count += 1;
        summary.reversal_minutes += Math.abs(delta);
        summary.net_manual_minutes += delta;
      }

      let bucket = staffBuckets.get(actorName);
      if (!bucket) {
        bucket = {
          actor_name: actorName,
          count: 0,
          added_minutes: 0,
          deducted_minutes: 0,
          reversed_minutes: 0,
          net_minutes: 0,
        };
        staffBuckets.set(actorName, bucket);
      }

      bucket.count += 1;
      bucket.net_minutes += delta;
      if (row.kind === 'reversal') {
        bucket.reversed_minutes += Math.abs(delta);
      } else if (delta > 0) {
        bucket.added_minutes += delta;
      } else if (delta < 0) {
        bucket.deducted_minutes += Math.abs(delta);
      }
    }

    const byStaff = Array.from(staffBuckets.values()).sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      const aActivity = a.added_minutes + a.deducted_minutes + a.reversed_minutes;
      const bActivity = b.added_minutes + b.deducted_minutes + b.reversed_minutes;
      if (bActivity !== aActivity) return bActivity - aActivity;
      return a.actor_name.localeCompare(b.actor_name);
    });

    const pageRows = filteredRows.slice(0, limit);

    // Track reversals already visible in the window, then check the venue for any
    // reversals recorded outside the window or excluded by kind/actor filters.
    const reversedIdSet = new Set();
    for (const row of allWindowRows) {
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
      const member = row.member_id ? memberMap.get(String(row.member_id)) : null;
      return {
        id: row.id,
        venue_id: row.venue_id,
        member_id: row.member_id,
        member_name: formatMemberName(member),
        member_number: row.member_number || member?.member_number || null,
        before_minutes: beforeMin,
        after_minutes: afterMin,
        delta_minutes: afterMin - beforeMin,
        actor_id: row.actor_id || null,
        actor_name: String(row.actor_name || '').trim() || 'System',
        reason: row.reason || '',
        kind: row.kind,
        operation_id: row.operation_id || null,
        reverses_id: row.reverses_id || null,
        is_reversed: reversedIdSet.has(String(row.id)),
        created_at: row.created_at,
      };
    });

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
          limit,
        },
        summary,
        by_staff: byStaff,
        receipts,
        total_matching: filteredRows.length,
        truncated: filteredRows.length > limit || Boolean(readTruncated),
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
