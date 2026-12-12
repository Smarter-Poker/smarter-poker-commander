/**
 * AI Floor & Cage Anomaly Radar API
 * GET /api/commander/reports/anomaly-radar?venue_id=X&range=today|week|month
 *
 * Deterministically evaluates floor and cage operational telemetry across
 * cash transactions, audit logs, day-close cage variances, and time-clock
 * entries to surface high-risk anomalies with actionable remediation steps.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  DEFAULT_TIME_ZONE,
  businessDateKey,
  reportRangeStartISO,
  zonedParts,
} from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import {
  DEFAULT_DUAL_APPROVAL_THRESHOLDS,
  normalizeDualApprovalThresholds,
} from '../../../src/lib/commander/auditChain';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';

// The most rows one source reads for the radar (r3 sweep 2026-12-11). Cash and
// audit rows were one .limit(2000) request each and the time clock one of
// 1,000; PostgREST returns at most 1,000 rows, so a month's radar judged the
// newest 1,000 events and said nothing.
export const RADAR_ROW_LIMIT = 20000;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const FIFTEEN_MIN_MS = 15 * 60 * 1000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/anomaly-radar');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function parseTimestampMs(raw) {
  if (!raw) return NaN;
  const ms = new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

function extractNumericAmount(record) {
  if (!record || typeof record !== 'object') return 0;
  const candidates = [
    record.amount,
    record.amount_usd,
    record.metadata?.amount,
    record.metadata?.amount_usd,
    record.changes?.amount,
    record.changes?.amount_usd,
  ];
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isFinite(n) && n !== 0) return roundMoney(n);
  }
  return 0;
}

function resolveActor(record) {
  if (!record || typeof record !== 'object') return 'Unknown Staff';
  const candidate =
    record.staff_name
    || record.actor_name
    || record.voided_by
    || record.processed_by
    || record.staff_id
    || record.closed_by_name
    || record.closed_by
    || record.user_id
    || record.metadata?.staff_name
    || record.metadata?.actor_name;
  const text = String(candidate || '').trim();
  return text || 'Unknown Staff';
}

function formatUsd(amount) {
  const n = roundMoney(Math.abs(Number(amount) || 0));
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Pure deterministic floor & cage anomaly detector.
 * Scores 5 operational anomaly patterns and computes an overall 0-100 risk score.
 */
export function detectOperationalAnomalies({
  cashTransactions = [],
  auditLogs = [],
  cageDrawerDiffs = [],
  timeClockEntries = [],
  timeZone = DEFAULT_TIME_ZONE,
  // Comp spikes are totalled per business day, the venue's rollover hour
  // included (r3 sweep 2026-12-11; was calendar midnight).
  rolloverHour = 0,
  thresholds = DEFAULT_DUAL_APPROVAL_THRESHOLDS,
} = {}) {
  const safeCash = Array.isArray(cashTransactions) ? cashTransactions.filter(Boolean) : [];
  const safeAudit = Array.isArray(auditLogs) ? auditLogs.filter(Boolean) : [];
  const safeDiffs = Array.isArray(cageDrawerDiffs) ? cageDrawerDiffs.filter(Boolean) : [];
  const safeClock = Array.isArray(timeClockEntries) ? timeClockEntries.filter(Boolean) : [];
  const normThresholds = normalizeDualApprovalThresholds(thresholds);

  const anomalies = [];
  const fallbackDetectedAt = new Date().toISOString();

  // ── 1. Repeated Voids / Refunds / Cancellations (>= 3 by same staff within 24h) ──
  const voidEventsByActor = new Map();
  const seenVoidTargetIds = new Set();

  for (const txn of safeCash) {
    const typeText = String(txn.type || '').toLowerCase();
    const isVoid = Boolean(txn.voided_at) || /(void|refund|cancel)/.test(typeText);
    if (!isVoid) continue;
    if (txn.id) seenVoidTargetIds.add(String(txn.id));
    const actor = resolveActor({
      staff_name: txn.staff_name,
      voided_by: txn.voided_by,
      processed_by: txn.processed_by,
      staff_id: txn.staff_id,
    });
    const ts = txn.voided_at || txn.created_at || fallbackDetectedAt;
    const ms = parseTimestampMs(ts);
    if (!voidEventsByActor.has(actor)) voidEventsByActor.set(actor, []);
    voidEventsByActor.get(actor).push({
      ms: Number.isFinite(ms) ? ms : 0,
      iso: ts,
      amount: Math.abs(extractNumericAmount(txn)),
    });
  }

  for (const log of safeAudit) {
    const actionText = `${log.action || ''} ${log.action_category || ''}`.toLowerCase();
    if (!/(void|refund|cancel)/.test(actionText)) continue;
    if (log.target_id && seenVoidTargetIds.has(String(log.target_id))) continue;
    const actor = resolveActor(log);
    const ts = log.created_at || fallbackDetectedAt;
    const ms = parseTimestampMs(ts);
    if (!voidEventsByActor.has(actor)) voidEventsByActor.set(actor, []);
    voidEventsByActor.get(actor).push({
      ms: Number.isFinite(ms) ? ms : 0,
      iso: ts,
      amount: Math.abs(extractNumericAmount(log)),
    });
  }

  for (const [actor, events] of voidEventsByActor.entries()) {
    const sorted = [...events].sort((a, b) => a.ms - b.ms);
    let bestCount = 0;
    let bestLatestIso = fallbackDetectedAt;
    let bestTotal = 0;
    for (let i = 0; i < sorted.length; i += 1) {
      let j = i;
      let sum = 0;
      while (j < sorted.length && (sorted[j].ms - sorted[i].ms) <= DAY_MS) {
        sum += sorted[j].amount;
        j += 1;
      }
      const windowCount = j - i;
      if (windowCount > bestCount) {
        bestCount = windowCount;
        bestLatestIso = sorted[j - 1]?.iso || fallbackDetectedAt;
        bestTotal = roundMoney(sum);
      }
    }
    if (bestCount >= 3) {
      anomalies.push({
        id: `repeated_voids:${actor}`,
        severity: bestCount >= 5 ? 'critical' : 'warning',
        category: 'repeated_voids',
        title: 'Repeated Voids Or Refunds Detected',
        detail: `${actor} Processed ${bestCount} Void, Refund, Or Cancel Actions Within 24 Hours${bestTotal > 0 ? ` Totaling ${formatUsd(bestTotal)}` : ''}.`,
        recommended_action: 'Audit Void Receipts And Confirm Manager Dual-Approval Sign-Off',
        detected_at: bestLatestIso,
        metrics: { actor, count_24h: bestCount, total_usd: bestTotal },
      });
    }
  }

  // ── 2. Unusual Comp Spike (> 3x average OR >= $500 single-shift total) ──
  const compShiftTotals = new Map();
  const compAmounts = [];

  for (const txn of safeCash) {
    if (txn.voided_at) continue;
    const typeText = String(txn.type || '').toLowerCase();
    if (!typeText.includes('comp')) continue;
    const amt = Math.abs(extractNumericAmount(txn));
    if (amt <= 0) continue;
    const ts = txn.created_at || fallbackDetectedAt;
    const shiftKey = businessDateKey(ts, timeZone, rolloverHour) || 'current_shift';
    const cur = compShiftTotals.get(shiftKey) || { total: 0, count: 0, latest: ts };
    cur.total = roundMoney(cur.total + amt);
    cur.count += 1;
    if (ts > cur.latest) cur.latest = ts;
    compShiftTotals.set(shiftKey, cur);
    compAmounts.push({ amt, ts, shiftKey });
  }

  for (const log of safeAudit) {
    const actionText = `${log.action || ''} ${log.action_category || ''}`.toLowerCase();
    if (!actionText.includes('comp')) continue;
    const amt = Math.abs(extractNumericAmount(log));
    if (amt <= 0) continue;
    const ts = log.created_at || fallbackDetectedAt;
    const shiftKey = businessDateKey(ts, timeZone, rolloverHour) || 'current_shift';
    const cur = compShiftTotals.get(shiftKey) || { total: 0, count: 0, latest: ts };
    cur.total = roundMoney(cur.total + amt);
    cur.count += 1;
    if (ts > cur.latest) cur.latest = ts;
    compShiftTotals.set(shiftKey, cur);
    compAmounts.push({ amt, ts, shiftKey });
  }

  if (compShiftTotals.size > 0) {
    const shiftEntries = [...compShiftTotals.entries()];
    const avgShiftTotal =
      shiftEntries.reduce((s, [, v]) => s + v.total, 0) / shiftEntries.length;
    const avgSingleAward = compAmounts.length > 0
      ? compAmounts.reduce((s, c) => s + c.amt, 0) / compAmounts.length
      : 0;

    let flaggedShift = null;
    for (const [shiftKey, info] of shiftEntries) {
      const exceedsShiftCap = info.total >= 500;
      const exceedsTripleShiftAvg = shiftEntries.length >= 2 && avgShiftTotal > 0 && info.total > avgShiftTotal * 3;
      const maxSingleInShift = compAmounts
        .filter((c) => c.shiftKey === shiftKey)
        .reduce((m, c) => Math.max(m, c.amt), 0);
      const exceedsTripleAwardAvg = compAmounts.length >= 3 && avgSingleAward > 0 && maxSingleInShift > avgSingleAward * 3;

      if (exceedsShiftCap || exceedsTripleShiftAvg || exceedsTripleAwardAvg) {
        if (!flaggedShift || info.total > flaggedShift.total) {
          flaggedShift = { shiftKey, ...info, maxSingleInShift };
        }
      }
    }

    if (flaggedShift) {
      anomalies.push({
        id: `unusual_comp_spike:${flaggedShift.shiftKey}`,
        severity: flaggedShift.total >= 1000 ? 'critical' : 'warning',
        category: 'unusual_comp_spike',
        title: 'Unusual Comp Award Spike',
        detail: `Shift ${flaggedShift.shiftKey} Recorded ${formatUsd(flaggedShift.total)} Across ${flaggedShift.count} Comp Awards (Baseline Shift Average ${formatUsd(avgShiftTotal)}).`,
        recommended_action: 'Verify Comp Authorizations Against Rated Player Hours And Manager Limits',
        detected_at: flaggedShift.latest,
        metrics: {
          shift_key: flaggedShift.shiftKey,
          shift_total_usd: flaggedShift.total,
          award_count: flaggedShift.count,
          average_shift_usd: roundMoney(avgShiftTotal),
        },
      });
    }
  }

  // ── 3. Repeated Cage Cash Variance Pattern (> $25 tolerance) ──
  const varianceTolerance = normThresholds.variance_tolerance_usd;
  const varianceHits = [];

  for (const diff of safeDiffs) {
    const rawVal =
      diff.variance
      ?? diff.cash_variance
      ?? diff.diff
      ?? diff.amount
      ?? diff.totals?.cash_variance;
    const n = Number(rawVal);
    if (!Number.isFinite(n)) continue;
    if (Math.abs(n) > varianceTolerance) {
      varianceHits.push({
        amount: roundMoney(n),
        at: diff.created_at || diff.close_date || fallbackDetectedAt,
        actor: resolveActor(diff),
      });
    }
  }

  for (const log of safeAudit) {
    const actionText = `${log.action || ''} ${log.action_category || ''}`.toLowerCase();
    if (!/(variance|drawer|blind_count|close_day|cage_count)/.test(actionText)) continue;
    const rawVal =
      log.metadata?.variance
      ?? log.metadata?.cash_variance
      ?? log.changes?.variance
      ?? log.changes?.cash_variance;
    const n = Number(rawVal);
    if (!Number.isFinite(n)) continue;
    if (Math.abs(n) > varianceTolerance) {
      varianceHits.push({
        amount: roundMoney(n),
        at: log.created_at || fallbackDetectedAt,
        actor: resolveActor(log),
      });
    }
  }

  if (varianceHits.length >= 2) {
    const maxAbs = varianceHits.reduce((m, v) => Math.max(m, Math.abs(v.amount)), 0);
    const netVariance = roundMoney(varianceHits.reduce((s, v) => s + v.amount, 0));
    const latest = varianceHits
      .map((v) => v.at)
      .sort()
      .pop() || fallbackDetectedAt;
    anomalies.push({
      id: 'cash_variance_pattern',
      severity: varianceHits.length >= 3 || maxAbs >= 250 ? 'critical' : 'warning',
      category: 'cash_variance_pattern',
      title: 'Repeated Cage Cash Variance Pattern',
      detail: `${varianceHits.length} Cage Counts Exceeded The ${formatUsd(varianceTolerance)} Variance Tolerance (Peak Variance ${formatUsd(maxAbs)}, Net ${netVariance >= 0 ? '+' : '-'}${formatUsd(netVariance)}).`,
      recommended_action: 'Perform Blind Cage Reconciliation And Dual-Custody Vault Audit',
      detected_at: latest,
      metrics: {
        breach_count: varianceHits.length,
        tolerance_usd: varianceTolerance,
        max_abs_variance_usd: roundMoney(maxAbs),
        net_variance_usd: netVariance,
      },
    });
  }

  // ── 4. Off-Hours High-Value Cage Activity (>= $1,000 between 03:00 and 07:00 local venue hours) ──
  const offHoursHits = [];

  for (const txn of safeCash) {
    const amt = Math.abs(extractNumericAmount(txn));
    if (amt < 1000) continue;
    const ts = txn.created_at;
    const parts = ts ? zonedParts(ts, timeZone) : null;
    if (!parts) continue;
    const isOffHours = (parts.hour >= 3 && parts.hour < 7) || (parts.hour === 7 && parts.minute === 0);
    if (!isOffHours) continue;
    offHoursHits.push({
      amount: amt,
      at: ts,
      actor: resolveActor(txn),
      type: txn.type || 'cage_transaction',
      hour: parts.hour,
    });
  }

  for (const log of safeAudit) {
    const actionText = `${log.action || ''} ${log.action_category || ''}`.toLowerCase();
    if (!/(cage|cash|fill|payout|vault|adjust|chip)/.test(actionText)) continue;
    const amt = Math.abs(extractNumericAmount(log));
    if (amt < 1000) continue;
    const ts = log.created_at;
    const parts = ts ? zonedParts(ts, timeZone) : null;
    if (!parts) continue;
    const isOffHours = (parts.hour >= 3 && parts.hour < 7) || (parts.hour === 7 && parts.minute === 0);
    if (!isOffHours) continue;
    offHoursHits.push({
      amount: amt,
      at: ts,
      actor: resolveActor(log),
      type: log.action || 'cage_adjustment',
      hour: parts.hour,
    });
  }

  if (offHoursHits.length > 0) {
    const totalAmt = roundMoney(offHoursHits.reduce((s, h) => s + h.amount, 0));
    const maxAmt = offHoursHits.reduce((m, h) => Math.max(m, h.amount), 0);
    const latest = offHoursHits
      .map((h) => h.at)
      .sort()
      .pop() || fallbackDetectedAt;
    anomalies.push({
      id: 'off_hours_cage_activity',
      severity: maxAmt >= 5000 || offHoursHits.length >= 2 ? 'critical' : 'warning',
      category: 'off_hours_cage_activity',
      title: 'Off-Hours High-Value Cage Activity',
      detail: `${offHoursHits.length} High-Value Cage Action${offHoursHits.length === 1 ? '' : 's'} (>= $1,000) Occurred Between 03:00 And 07:00 Local Venue Time Totaling ${formatUsd(totalAmt)}.`,
      recommended_action: 'Verify Floor Supervisor Authorization And Surveillance Footage For Off-Hours Cage Access',
      detected_at: latest,
      metrics: {
        event_count: offHoursHits.length,
        total_usd: totalAmt,
        max_single_usd: roundMoney(maxAmt),
        timezone: timeZone,
      },
    });
  }

  // ── 5. Rapid High-Value Manual Adjustments (>= 2 events >= $2,500 within 15 minutes) ──
  const highValueAdjustments = [];

  for (const txn of safeCash) {
    const amt = Math.abs(extractNumericAmount(txn));
    if (amt < 2500) continue;
    const text = `${txn.type || ''} ${txn.notes || ''}`.toLowerCase();
    if (!/(adjust|manual|override|fill|payout|correction|void)/.test(text)) continue;
    const ts = txn.created_at || fallbackDetectedAt;
    const ms = parseTimestampMs(ts);
    if (!Number.isFinite(ms)) continue;
    highValueAdjustments.push({ ms, iso: ts, amount: amt, actor: resolveActor(txn) });
  }

  for (const log of safeAudit) {
    const amt = Math.abs(extractNumericAmount(log));
    if (amt < 2500) continue;
    const text = `${log.action || ''} ${log.action_category || ''}`.toLowerCase();
    if (!/(adjust|manual|override|fill|payout|correction|void)/.test(text)) continue;
    const ts = log.created_at || fallbackDetectedAt;
    const ms = parseTimestampMs(ts);
    if (!Number.isFinite(ms)) continue;
    highValueAdjustments.push({ ms, iso: ts, amount: amt, actor: resolveActor(log) });
  }

  if (highValueAdjustments.length >= 2) {
    const sorted = [...highValueAdjustments].sort((a, b) => a.ms - b.ms);
    let bestBurst = [];
    for (let i = 0; i < sorted.length; i += 1) {
      const burst = [sorted[i]];
      for (let j = i + 1; j < sorted.length && (sorted[j].ms - sorted[i].ms) <= FIFTEEN_MIN_MS; j += 1) {
        burst.push(sorted[j]);
      }
      if (burst.length > bestBurst.length) {
        bestBurst = burst;
      }
    }
    if (bestBurst.length >= 2) {
      const burstTotal = roundMoney(bestBurst.reduce((s, e) => s + e.amount, 0));
      const latestIso = bestBurst[bestBurst.length - 1]?.iso || fallbackDetectedAt;
      anomalies.push({
        id: 'rapid_high_value_adjustments',
        severity: 'critical',
        category: 'rapid_high_value_adjustments',
        title: 'Rapid High-Value Manual Adjustments',
        detail: `${bestBurst.length} Manual Adjustments Of $2,500+ Executed Within 15 Minutes Totaling ${formatUsd(burstTotal)}.`,
        recommended_action: 'Lock Cage Overrides And Require Owner Dual-Approval Review Immediately',
        detected_at: latestIso,
        metrics: {
          burst_count: bestBurst.length,
          burst_total_usd: burstTotal,
          window_minutes: 15,
        },
      });
    }
  }

  // Sort critical first, then warning, then info
  const severityRank = { critical: 0, warning: 1, info: 2 };
  anomalies.sort((a, b) => (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9));

  const rawScore = anomalies.reduce((score, item) => {
    if (item.severity === 'critical') return score + 30;
    if (item.severity === 'warning') return score + 15;
    return score + 5;
  }, 0);
  const risk_score = Math.min(100, rawScore);
  const risk_level =
    risk_score >= 60 ? 'critical'
      : risk_score >= 30 ? 'high'
        : risk_score >= 15 ? 'elevated'
          : 'low';

  return {
    risk_score,
    risk_level,
    anomaly_count: anomalies.length,
    anomalies,
    evaluated_counts: {
      cash_transactions: safeCash.length,
      audit_logs: safeAudit.length,
      cage_drawer_diffs: safeDiffs.length,
      time_clock_entries: safeClock.length,
    },
  };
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

    const paged = (buildQuery) => readAllPages(buildQuery, { maxRows: RADAR_ROW_LIMIT })
      .then((r) => ({ data: r.rows, truncated: r.truncated, error: null }), (error) => ({ data: null, truncated: false, error }));
    const [cashRes, auditRes, closeRes, clockRes, settingsRes] = await Promise.all([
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
    ]);
    const cashRows = cashRes.data ? sortRows(cashRes.data, [['created_at', 'desc'], ['id', 'desc']]) : null;
    const auditRows = auditRes.data ? sortRows(auditRes.data, [['created_at', 'desc'], ['id', 'desc']]) : null;
    const { data: closeRows, error: closeErr } = closeRes;
    const clockRows = clockRes.data;
    const { data: settingsRow, error: settingsErr } = settingsRes;
    const cashErr = cashRes.error;
    const auditErr = auditRes.error;
    const clockErr = clockRes.error;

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
      cageDrawerDiffs,
      timeClockEntries: Array.isArray(clockRows) ? clockRows : [],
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
        rows_truncated: Boolean(cashRes.truncated || auditRes.truncated || clockRes.truncated),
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
