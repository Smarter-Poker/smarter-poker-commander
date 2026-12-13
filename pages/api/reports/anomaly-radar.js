/**
 * AI Floor & Cage Anomaly Radar API
 * GET /api/commander/reports/anomaly-radar?venue_id=X&range=today|week|month
 *
 * Deterministically evaluates floor and cage operational telemetry via the
 * unified 8-signal anomaly engine (`src/lib/commander/anomalyAlerts.js`) across
 * cash transactions, audit logs, comp logs, time-billing sessions, day-close
 * cage variances, and time-clock entries so every Needs Attention alert links
 * to and displays the exact same alert on Reports Hub.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  DEFAULT_TIME_ZONE,
  reportRangeStartISO,
} from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import {
  DEFAULT_DUAL_APPROVAL_THRESHOLDS,
  normalizeDualApprovalThresholds,
} from '../../../src/lib/commander/auditChain';
import { detectUnifiedAnomalies } from '../../../src/lib/commander/anomalyAlerts';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';
import { toVenueIdInt } from '../../../src/lib/commander/dedicatedLedgerAdapter';

const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);
function isMissingTableError(err) {
  return Boolean(err && MISSING_TABLE_CODES.has(String(err.code || '')));
}

// The most rows one source reads for the radar (r3 sweep 2026-12-11). Cash and
// audit rows were one .limit(2000) request each and the time clock one of
// 1,000; PostgREST returns at most 1,000 rows, so a month's radar judged the
// newest 1,000 events and said nothing.
export const RADAR_ROW_LIMIT = 20000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/anomaly-radar');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Pure deterministic floor & cage anomaly detector.
 * Delegates to the unified 8-signal engine in `src/lib/commander/anomalyAlerts.js`.
 */
export function detectOperationalAnomalies({
  cashTransactions = [],
  auditLogs = [],
  compLogs = [],
  timeSessions = [],
  cageDrawerDiffs = [],
  timeClockEntries = [],
  promotionAwards = [],
  highHands = [],
  jackpotLedger = [],
  timeZone = DEFAULT_TIME_ZONE,
  // Comp spikes are totalled per business day, the venue's rollover hour
  // included (r3 sweep 2026-12-11; was calendar midnight).
  rolloverHour = 0,
  thresholds = DEFAULT_DUAL_APPROVAL_THRESHOLDS,
  now = Date.now(),
} = {}) {
  return detectUnifiedAnomalies({
    cashTransactions,
    auditLogs,
    compLogs,
    timeSessions,
    cageDrawerDiffs,
    timeClockEntries,
    promotionAwards,
    highHands,
    jackpotLedger,
    timeZone,
    rolloverHour,
    thresholds,
    now,
    enforceRecentWindow: false,
    includeOffHours: true,
  });
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res, req.query.venue_id || null);
    if (!staff) return;
    // Floor and cage anomalies: supervisors and up, not every tablet session.
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Anomaly Radar')) return;

    const venueId = req.query.venue_id || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Anomaly Radar')) return;

    const rangeParam = String(req.query.range || 'week').trim().toLowerCase();
    const range = ['today', 'week', 'month'].includes(rangeParam) ? rangeParam : 'week';

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const startIso = reportRangeStartISO(range, timeZone, new Date(), rolloverHour);

    const paged = (buildQuery, { allowMissingTable = false } = {}) => readAllPages(buildQuery, { maxRows: RADAR_ROW_LIMIT })
      .then(
        (r) => ({ data: r.rows, truncated: r.truncated, error: null }),
        (error) => (
          allowMissingTable && isMissingTableError(error)
            ? { data: [], truncated: false, error: null }
            : { data: null, truncated: false, error }
        )
      );
    const venueInt = toVenueIdInt(venueId);
    const [
      cashRes,
      auditRes,
      compRes,
      sessionsRes,
      closeRes,
      clockRes,
      settingsRes,
      awardsRes,
      highHandsRes,
      jackpotLedgerRes,
    ] = await Promise.all([
      paged(() => supabase
        .from('commander_cash_transactions')
        .select('id, type, amount, player_name, processed_by, voided_by, voided_at, void_reason, notes, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', startIso)),
      paged(() => supabase
        .from('commander_audit_logs')
        .select('id, action, action_category, actor_name, actor_type, staff_id, user_id, target_type, target_id, target_name, changes, metadata, status, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', startIso)),
      paged(() => supabase
        .from('commander_member_comp_log')
        .select('id, member_id, amount, type, authorized_by, processed_by, reason, notes, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', startIso)),
      paged(() => supabase
        .from('commander_table_sessions')
        .select('id, table_number, seat_number, player_name, status, started_at, ended_at, ended_by, total_charge, amount_paid, updated_at')
        .eq('venue_id', venueId)
        .or(`started_at.gte.${startIso},ended_at.gte.${startIso},updated_at.gte.${startIso}`)),
      supabase
        .from('commander_day_closes')
        .select('id, close_date, closed_by, closed_by_name, totals, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', startIso)
        .order('created_at', { ascending: false })
        .limit(60),
      paged(() => supabase
        .from('commander_time_clock')
        .select('id, staff_id, clock_in, clock_out, hours_worked, created_at')
        .eq('venue_id', venueId)
        .gte('clock_in', startIso)),
      supabase
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
      paged(() => supabase
        .from('commander_promotion_awards')
        .select('id, player_id, player_name, award_type, prize_value, status, paid_at, created_at, notes, metadata')
        .eq('venue_id', venueId)
        .or(`created_at.gte.${startIso},paid_at.gte.${startIso}`), { allowMissingTable: true }),
      paged(() => supabase
        .from('commander_high_hands')
        .select('id, player_id, player_name, table_id, table_number, prize_amount, status, updated_at, created_at, notes')
        .eq('venue_id', venueId)
        .or(`created_at.gte.${startIso},updated_at.gte.${startIso}`), { allowMissingTable: true }),
      paged(() => supabase
        .from('commander_jackpot_ledger')
        .select('id, pool_key, entry_type, amount_cents, balance_after_cents, created_by, notes, created_at')
        .eq('venue_id', venueInt !== null ? venueInt : venueId)
        .gte('created_at', startIso), { allowMissingTable: true }),
    ]);
    const cashRows = cashRes.data ? sortRows(cashRes.data, [['created_at', 'desc'], ['id', 'desc']]) : null;
    const auditRows = auditRes.data ? sortRows(auditRes.data, [['created_at', 'desc'], ['id', 'desc']]) : null;
    const compRows = compRes.data;
    const sessionRows = sessionsRes.data;
    const { data: closeRows, error: closeErr } = closeRes;
    const clockRows = clockRes.data;
    const { data: settingsRow, error: settingsErr } = settingsRes;
    const awardRows = awardsRes.data;
    const highHandRows = highHandsRes.data;
    const jackpotLedgerRows = jackpotLedgerRes.data;
    const cashErr = cashRes.error;
    const auditErr = auditRes.error;
    const compErr = compRes.error;
    const sessionsErr = sessionsRes.error;
    const clockErr = clockRes.error;
    const awardsErr = awardsRes.error;
    const highHandsErr = highHandsRes.error;
    const jackpotLedgerErr = jackpotLedgerRes.error;

    if (cashErr) {
      console.error('[reports/anomaly-radar] cash transactions query failed:', cashErr.message || cashErr);
      return res.status(500).json({ success: false, error: 'Database Error' });
    }
    if (auditErr) {
      console.error('[reports/anomaly-radar] audit logs query failed:', auditErr.message || auditErr);
      return res.status(500).json({ success: false, error: 'Database Error' });
    }
    // A secondary source that cannot be read is named in the answer, so the
    // panel says the radar is incomplete instead of scoring the room on zeros.
    const sourcesUnavailable = [];
    if (compErr) {
      console.error('[reports/anomaly-radar] comp logs query failed:', compErr.message || compErr);
      sourcesUnavailable.push('comp_logs');
    }
    if (sessionsErr) {
      console.error('[reports/anomaly-radar] table sessions query failed:', sessionsErr.message || sessionsErr);
      sourcesUnavailable.push('time_sessions');
    }
    if (closeErr) {
      console.error('[reports/anomaly-radar] day closes query failed:', closeErr.message || closeErr);
      sourcesUnavailable.push('day_closes');
    }
    if (clockErr) {
      console.error('[reports/anomaly-radar] time clock query failed:', clockErr.message || clockErr);
      sourcesUnavailable.push('time_clock');
    }
    if (settingsErr) {
      console.error('[reports/anomaly-radar] venue settings query failed:', settingsErr.message || settingsErr);
      sourcesUnavailable.push('thresholds');
    }
    if (awardsErr) {
      console.error('[reports/anomaly-radar] promotion awards query failed:', awardsErr.message || awardsErr);
      sourcesUnavailable.push('promotion_awards');
    }
    if (highHandsErr) {
      console.error('[reports/anomaly-radar] high hands query failed:', highHandsErr.message || highHandsErr);
      sourcesUnavailable.push('high_hands');
    }
    if (jackpotLedgerErr) {
      console.error('[reports/anomaly-radar] jackpot ledger query failed:', jackpotLedgerErr.message || jackpotLedgerErr);
      sourcesUnavailable.push('jackpot_ledger');
    }

    const custom = settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
      ? settingsRow.desk_customization
      : {};
    const thresholds = normalizeDualApprovalThresholds(custom.tc_config?.dual_approval_thresholds);

    const cageDrawerDiffs = (Array.isArray(closeRows) ? closeRows : [])
      .filter((row) => row?.totals && row.totals.cash_variance !== undefined && row.totals.cash_variance !== null)
      .map((row) => ({
        id: row.id,
        close_date: row.close_date,
        created_at: row.created_at,
        closed_by_name: row.closed_by_name,
        variance: Number(row.totals.cash_variance),
      }));

    const radar = detectOperationalAnomalies({
      cashTransactions: Array.isArray(cashRows) ? cashRows : [],
      auditLogs: Array.isArray(auditRows) ? auditRows : [],
      compLogs: Array.isArray(compRows) ? compRows : [],
      timeSessions: Array.isArray(sessionRows) ? sessionRows : [],
      cageDrawerDiffs,
      timeClockEntries: Array.isArray(clockRows) ? clockRows : [],
      promotionAwards: Array.isArray(awardRows) ? awardRows : [],
      highHands: Array.isArray(highHandRows) ? highHandRows : [],
      jackpotLedger: Array.isArray(jackpotLedgerRows) ? jackpotLedgerRows : [],
      timeZone,
      rolloverHour,
      thresholds,
    });

    return res.status(200).json({
      success: true,
      data: {
        ...radar,
        range,
        timezone: timeZone,
        window_start: startIso,
        thresholds,
        sources_unavailable: sourcesUnavailable,
        rows_truncated: Boolean(
          cashRes.truncated
          || auditRes.truncated
          || compRes.truncated
          || sessionsRes.truncated
          || clockRes.truncated
          || awardsRes.truncated
          || highHandsRes.truncated
          || jackpotLedgerRes.truncated
        ),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] reports/anomaly-radar:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
