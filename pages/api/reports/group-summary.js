/**
 * Multi-Venue / Group Consolidated Reporting API
 * GET /api/commander/reports/group-summary?days=7|30|90&range=today|week|month|quarter|custom&start=&end=&venue_ids=&format=json|accounting-csv
 *
 * Strictly resolves authorized venues for the authenticated manager/owner via
 * `resolveAuthorizedGroupVenues` (refusing any unauthorized client-supplied venue_id),
 * computes each venue's Revenue, Daily Summary, Table Utilization, Waitlist, and
 * Tax/Title 31 metrics on that venue's own business-day timezone + rollover hour
 * using paged reads (`readAllPages`), and returns per-venue + consolidated totals
 * or a balanced consolidated group accounting journal CSV (`?format=accounting-csv`).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardManager } from '../../../src/lib/commander/auth';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { addDaysToKey, businessDateKey, isDateKey } from '../../../src/lib/commander/businessDate';
import { periodInstants, presetPeriodKeys } from '../../../src/lib/commander/periodComparison';
import { computePeriodMetrics } from '../../../src/lib/commander/periodMetrics';
import { isCompAwardReversal } from '../../../src/lib/commander/compVoids';
import { denyExportPermission, logExportAudit } from '../../../src/lib/commander/exportPermissions';
import { csvSafeCell } from '../../../src/lib/commander/csvSafe';
import {
  resolveAuthorizedGroupVenues,
  validateRequestedGroupVenues,
  consolidateVenueSummaries,
  buildGroupAccountingJournalCsv,
} from '../../../src/lib/commander/groupScope';

export { csvSafeCell };

const ROW_CAP = 50000;
const ALLOWED_DAYS = new Set([1, 7, 30, 90]);
const ALLOWED_RANGES = new Set(['today', 'week', 'month', 'quarter', 'custom']);
const RANGE_TO_DAYS = { today: 1, week: 7, month: 30, quarter: 90 };

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/group-summary');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function round1(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

/**
 * Resolve business-day keys for a venue given days/range/start/end query params.
 */
export function resolveGroupPeriodKeys(query = {}, timeZone = 'America/Chicago', rolloverHour = 0, now = new Date()) {
  const todayKey = businessDateKey(now, timeZone, rolloverHour);
  if (!isDateKey(todayKey)) return null;

  const rawRange = typeof query.range === 'string' && query.range.trim() ? query.range.trim().toLowerCase() : '';
  const rawStart = typeof query.start === 'string' ? query.start.trim() : '';
  const rawEnd = typeof query.end === 'string' ? query.end.trim() : '';

  if (rawRange === 'custom' || (rawStart && rawEnd)) {
    if (!isDateKey(rawStart) || !isDateKey(rawEnd) || rawStart > rawEnd) return null;
    return { range: 'custom', startKey: rawStart, endKey: rawEnd, days: null };
  }

  if (rawRange) {
    if (!ALLOWED_RANGES.has(rawRange)) return null;
    const preset = presetPeriodKeys(rawRange, todayKey);
    if (!preset) return null;
    return { range: rawRange, startKey: preset.startKey, endKey: preset.endKey, days: RANGE_TO_DAYS[rawRange] || preset.days };
  }

  const rawDays = query.days !== undefined && query.days !== '' ? Number(query.days) : 30;
  if (!Number.isInteger(rawDays) || !ALLOWED_DAYS.has(rawDays)) return null;
  const startKey = addDaysToKey(todayKey, -(rawDays - 1));
  const rangeName = rawDays === 1 ? 'today' : rawDays === 7 ? 'week' : rawDays === 90 ? 'quarter' : 'month';
  return { range: rangeName, startKey, endKey: todayKey, days: rawDays };
}

async function loadSingleVenueSummary(supabase, venue, query, now) {
  const venueId = venue.venue_id;
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
  const period = resolveGroupPeriodKeys(query, timeZone, rolloverHour, now);
  if (!period) return null;

  const win = periodInstants(period.startKey, period.endKey, timeZone, rolloverHour);
  if (!win) return null;

  const [
    metrics,
    compRead,
    cashRead,
    tablesRes,
    waitlistRead,
    taxRead,
    ctrRead,
  ] = await Promise.all([
    computePeriodMetrics(supabase, venueId, win.start, win.endInclusive),
    readAllPages(
      () => supabase
        .from('commander_member_comp_log')
        .select('id, type, amount, created_at, notes')
        .eq('venue_id', venueId)
        .gte('created_at', win.start)
        .lt('created_at', win.end),
      { maxRows: ROW_CAP }
    ),
    readAllPages(
      () => supabase
        .from('commander_cash_transactions')
        .select('id, type, amount, voided_at, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', win.start)
        .lt('created_at', win.end),
      { maxRows: ROW_CAP }
    ),
    supabase
      .from('commander_tables')
      .select('id, table_number, max_seats, status')
      .eq('venue_id', venueId)
      .limit(1000),
    readAllPages(
      () => supabase
        .from('commander_waitlist')
        .select('id, status, created_at, last_called_at, seated_at')
        .eq('venue_id', venueId)
        .gte('created_at', win.start)
        .lt('created_at', win.end),
      { maxRows: ROW_CAP }
    ),
    readAllPages(
      () => supabase
        .from('commander_tax_events')
        .select('id, event_date, net_amount, w2g_generated')
        .eq('venue_id', venueId)
        .gte('event_date', period.startKey)
        .lte('event_date', period.endKey),
      { maxRows: ROW_CAP }
    ),
    readAllPages(
      () => supabase
        .from('commander_ctr_filings')
        .select('id, business_date, filed_at, due_date')
        .eq('venue_id', venueId)
        .gte('business_date', period.startKey)
        .lte('business_date', period.endKey),
      { maxRows: ROW_CAP }
    ),
  ]);

  if (tablesRes.error) {
    console.warn('[reports/group-summary] Tables lookup failed:', tablesRes.error.message);
    throw tablesRes.error;
  }

  // Comps
  const compRows = compRead.rows || [];
  const compAwards = compRows.filter((c) => c.type === 'award' || c.type === 'auto_hourly' || !c.type);
  const compVoids = compRows.filter((c) => isCompAwardReversal(c));
  const compsIssued = roundMoney(compAwards.reduce((s, c) => s + Math.abs(parseFloat(c.amount) || 0), 0));
  const compsVoided = roundMoney(compVoids.reduce((s, c) => s + Math.abs(parseFloat(c.amount) || 0), 0));
  const compsNet = roundMoney(Math.max(0, compsIssued - compsVoided));

  // Cash flow (chip buy-ins vs cash-outs, excluding voided)
  const activeCash = (cashRead.rows || []).filter((t) => !t.voided_at && t.type !== 'void');
  const cashIn = roundMoney(
    activeCash
      .filter((t) => t.type === 'buy_in' || t.type === 'add_on')
      .reduce((s, t) => s + (parseFloat(t.amount) || 0), 0)
  );
  const cashOut = roundMoney(
    activeCash
      .filter((t) => t.type === 'cash_out')
      .reduce((s, t) => s + (parseFloat(t.amount) || 0), 0)
  );

  // Table utilization
  const tables = Array.isArray(tablesRes.data) ? tablesRes.data : [];
  const totalTables = tables.length;
  const activeTables = tables.filter((t) => String(t.status || '').toLowerCase() === 'in_use').length;
  const avgMaxSeats = totalTables > 0
    ? tables.reduce((s, t) => s + (Number(t.max_seats) || 9), 0) / totalTables
    : 9;
  const tableHours = Number(metrics.table_hours) || 0;
  const seatHours = Number(metrics.seat_hours) || 0;
  const avgSeatOccupancy = tableHours > 0 && avgMaxSeats > 0
    ? Math.min(100, round1((seatHours / (tableHours * avgMaxSeats)) * 100))
    : 0;

  // Waitlist
  const wlRows = waitlistRead.rows || [];
  let wlSeated = 0;
  let wlAbandoned = 0;
  const waitSamples = [];
  for (const w of wlRows) {
    if (w.status === 'seated') {
      wlSeated += 1;
    } else if (w.status === 'removed' || w.status === 'passed' || w.status === 'no_show' || w.status === 'cancelled') {
      wlAbandoned += 1;
    }
    const target = w.seated_at || w.last_called_at;
    if (target && w.created_at) {
      const mins = (new Date(target).getTime() - new Date(w.created_at).getTime()) / 60000;
      if (Number.isFinite(mins) && mins >= 0) waitSamples.push(mins);
    }
  }
  const wlResolved = wlSeated + wlAbandoned;
  const avgWaitMinutes = waitSamples.length > 0
    ? round1(waitSamples.reduce((a, b) => a + b, 0) / waitSamples.length)
    : 0;

  // Tax & CTR
  const taxRows = taxRead.rows || [];
  const w2gGenerated = taxRows.filter((t) => Boolean(t.w2g_generated)).length;
  const w2gPending = taxRows.length - w2gGenerated;
  const w2gNetTotal = roundMoney(taxRows.reduce((s, t) => s + (Number(t.net_amount) || 0), 0));

  const ctrRows = ctrRead.rows || [];
  const ctrOpenCount = ctrRows.filter((c) => !c.filed_at).length;

  const revBreakdown = metrics.revenue_breakdown || {};
  const totalRevenue = roundMoney(metrics.revenue);

  return {
    venue_id: venueId,
    venue_name: venue.name,
    city: venue.city,
    state: venue.state,
    timezone: timeZone,
    rollover_hour: rolloverHour,
    is_primary: Boolean(venue.is_primary),
    date_range: {
      start_key: period.startKey,
      end_key: period.endKey,
      start: win.start,
      end: win.endInclusive,
      label: period.range,
    },
    revenue: {
      total_revenue: totalRevenue,
      time_revenue: roundMoney(revBreakdown.time_revenue),
      membership_revenue: roundMoney(revBreakdown.membership_revenue),
      tournament_fees: roundMoney(revBreakdown.tournament_fees),
      tournament_prize_pools: roundMoney(revBreakdown.tournament_prize_pools),
      comps_issued: compsIssued,
      comps_voided: compsVoided,
      comps_net: compsNet,
      net_after_comps: roundMoney(totalRevenue - compsNet),
      cash_in: cashIn,
      cash_out: cashOut,
    },
    daily_summary: {
      total_players: Number(metrics.total_players) || 0,
      cash_players: Number(metrics.cash_players) || 0,
      tournament_entries: Number(metrics.tournament_entries) || 0,
      tournaments_run: Number(metrics.tournaments_run) || 0,
    },
    table_utilization: {
      total_tables: totalTables,
      active_tables: activeTables,
      table_hours: tableHours,
      seat_hours: seatHours,
      avg_seat_occupancy_percent: avgSeatOccupancy,
      revenue_per_table_hour: tableHours > 0 ? roundMoney(totalRevenue / tableHours) : 0,
    },
    waitlist: {
      total_entries: wlRows.length,
      seated: wlSeated,
      resolved_entries: wlResolved,
      abandoned: wlAbandoned,
      conversion_rate: wlResolved > 0 ? Math.round((wlSeated / wlResolved) * 100) : 0,
      abandonment_rate: wlResolved > 0 ? Math.round((wlAbandoned / wlResolved) * 100) : 0,
      avg_wait_minutes: avgWaitMinutes,
      wait_samples: waitSamples.length,
    },
    tax: {
      w2g_events: taxRows.length,
      w2g_generated: w2gGenerated,
      w2g_pending: w2gPending,
      w2g_net_total: w2gNetTotal,
      ctr_filings_total: ctrRows.length,
      ctr_open_count: ctrOpenCount,
    },
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    const supabase = getSupabase();
    const authorizedVenues = await resolveAuthorizedGroupVenues(supabase, staff);
    if (authorizedVenues.length === 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue Context Is Required' });
    }

    const requestedCheck = validateRequestedGroupVenues(authorizedVenues, req.query.venue_ids);
    if (!requestedCheck.ok) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'WRONG_VENUE',
          message: 'One Or More Requested Venues Belong To A Different Group',
        },
      });
    }

    const selectedVenues = requestedCheck.venues;
    const now = new Date();

    const primaryVenue = selectedVenues.find((v) => v.is_primary) || selectedVenues[0];
    const primaryCtx = await fetchVenueBusinessContext(supabase, primaryVenue.venue_id);

    // Lightweight metadata-only discovery mode: zero transaction/session table scans
    const metaOnlyParam = String(req.query?.meta_only || '').trim().toLowerCase();
    if (metaOnlyParam === '1' || metaOnlyParam === 'true') {
      return res.status(200).json({
        success: true,
        data: {
          meta_only: true,
          generated_at: now.toISOString(),
          authorized_venue_count: authorizedVenues.length,
          selected_venue_count: selectedVenues.length,
          primary_timezone: primaryCtx.timeZone,
          primary_rollover_hour: primaryCtx.rolloverHour,
          venues: selectedVenues.map((v) => ({
            venue_id: v.venue_id,
            id: v.id,
            name: v.name,
            city: v.city,
            state: v.state,
            timezone: v.timezone,
            venue_type: v.venue_type,
            is_primary: Boolean(v.is_primary),
          })),
        },
      });
    }

    const format = typeof req.query.format === 'string' ? req.query.format.trim().toLowerCase() : 'json';
    if (format === 'accounting-csv') {
      if (denyExportPermission(res, staff, 'accounting_journal', 'Group Accounting Journal Export')) return;
    }

    // Validate period parameters upfront against the primary venue's business context
    const primaryPeriod = resolveGroupPeriodKeys(req.query, primaryCtx.timeZone, primaryCtx.rolloverHour, now);
    if (!primaryPeriod) {
      return res.status(400).json({ success: false, error: 'Invalid Date Range' });
    }

    const perVenueSummaries = await Promise.all(
      selectedVenues.map((venue) => loadSingleVenueSummary(supabase, venue, req.query, now))
    );
    const validSummaries = perVenueSummaries.filter(Boolean);
    const consolidatedResult = consolidateVenueSummaries(validSummaries);

    if (format === 'accounting-csv') {
      const csv = buildGroupAccountingJournalCsv(consolidatedResult, {
        startKey: primaryPeriod.startKey,
        endKey: primaryPeriod.endKey,
      });
      const safeStart = primaryPeriod.startKey.replace(/[^0-9-]/g, '');
      const safeEnd = primaryPeriod.endKey.replace(/[^0-9-]/g, '');
      const rowCount = Math.max(0, csv.split('\n').length - 1);
      await logExportAudit(supabase, {
        venueId: primaryVenue.venue_id,
        staff,
        exportType: 'accounting_journal',
        format: 'accounting-csv',
        dateFrom: primaryPeriod.startKey,
        dateTo: primaryPeriod.endKey,
        rowCount,
        action: 'export_group_accounting_journal',
        targetType: 'group_summary',
        targetId: selectedVenues.map((v) => v.venue_id).join(','),
        metadata: { venue_count: selectedVenues.length },
        req,
      });
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="group-accounting-journal-${safeStart}-to-${safeEnd}.csv"`);
      return res.status(200).send(`\uFEFF${csv}`);
    }

    return res.status(200).json({
      success: true,
      data: {
        generated_at: now.toISOString(),
        authorized_venue_count: authorizedVenues.length,
        selected_venue_count: selectedVenues.length,
        primary_timezone: primaryCtx.timeZone,
        primary_rollover_hour: primaryCtx.rolloverHour,
        period: {
          range: primaryPeriod.range,
          days: primaryPeriod.days,
          start_key: primaryPeriod.startKey,
          end_key: primaryPeriod.endKey,
        },
        consolidated: consolidatedResult.consolidated,
        venues: consolidatedResult.venues,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[reports/group-summary] Error report failed:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/group-summary:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
