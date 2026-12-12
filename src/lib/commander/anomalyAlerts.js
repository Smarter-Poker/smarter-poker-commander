/**
 * Unified 8-Signal Floor & Cage Shrinkage / Anomaly Detection Engine (R5 Closure)
 *
 * Single authoritative deterministic detector shared by:
 *  - GET /api/commander/reports/anomaly-radar (Reports Hub, Close Day, Dashboard, Admin)
 *  - src/lib/commander/floorAttentionServer.js (Needs Attention executive alerts)
 *
 * Evaluates all 8 operational & compliance signals so every Floor Attention alert
 * links to and matches an identical alert card inside Anomaly Radar:
 *  1. Void / refund spikes (void_spike / repeated_voids)
 *  2. Manual time-billing overrides & waived charges (time_billing_override)
 *  3. Unusual comp grant bursts & shift spikes — strictly excluding comp voids (comp_burst / unusual_comp_spike)
 *  4. Repeated failed PIN attempts & security lockouts (pin_lockout)
 *  5. Large rapid cash-outs (rapid_cashout)
 *  6. Repeated cage cash variance pattern (cash_variance_pattern)
 *  7. Off-hours high-value cage activity 03:00–07:00 local time (off_hours_cage_activity)
 *  8. Rapid high-value manual adjustments >= $2,500 within 15 min (rapid_high_value_adjustments)
 */
import { isCompAwardReversal } from './compVoids';
import {
  DEFAULT_TIME_ZONE,
  businessDateKey,
  zonedParts,
} from './businessDate';
import {
  DEFAULT_DUAL_APPROVAL_THRESHOLDS,
  normalizeDualApprovalThresholds,
} from './auditChain';

export const ANOMALY_ALERT_ROLES = Object.freeze(['owner', 'manager', 'gm', 'admin']);
export const ANOMALY_RADAR_ROUTE = '/commander/reports?panel=anomaly-radar';
export const SYSTEM_HEALTH_ROUTE = '/commander/system-info';

export const UNIFIED_ANOMALY_SIGNALS = Object.freeze([
  'void_spike',
  'time_billing_override',
  'comp_burst',
  'pin_lockout',
  'rapid_cashout',
  'cash_variance_pattern',
  'off_hours_cage_activity',
  'rapid_high_value_adjustments',
]);

export const VOID_SPIKE_COUNT_HIGH = 3;
export const VOID_SPIKE_COUNT_CRITICAL = 5;
export const VOID_SPIKE_USD_HIGH = 1000;
export const VOID_SPIKE_USD_CRITICAL = 2500;

export const TIME_OVERRIDE_COUNT_HIGH = 2;
export const TIME_OVERRIDE_COUNT_CRITICAL = 4;
export const TIME_OVERRIDE_WAIVED_USD_HIGH = 50;
export const TIME_OVERRIDE_WAIVED_USD_CRITICAL = 200;

export const COMP_BURST_COUNT_HIGH = 4;
export const COMP_BURST_COUNT_CRITICAL = 8;
export const COMP_BURST_USD_HIGH = 500;
export const COMP_BURST_USD_CRITICAL = 1000;
export const COMP_BURST_WINDOW_MS = 2 * 60 * 60 * 1000;

export const PIN_FAILURE_COUNT_HIGH = 5;
export const PIN_FAILURE_COUNT_CRITICAL = 10;
export const PIN_FAILURE_WINDOW_MS = 60 * 60 * 1000;

export const RAPID_CASHOUT_SINGLE_HIGH = 5000;
export const RAPID_CASHOUT_SINGLE_CRITICAL = 10000;
export const RAPID_CASHOUT_BURST_ITEM_MIN = 2500;
export const RAPID_CASHOUT_BURST_WINDOW_MS = 30 * 60 * 1000;

const FIFTEEN_MIN_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const COMP_NON_GRANT_RE = /(void|reversal|cancel|redeem|debit|spend|expire|deduct)/;

export function canViewAnomalyAlerts(role) {
  return ANOMALY_ALERT_ROLES.includes(String(role || '').trim().toLowerCase());
}

function toNowMs(now) {
  if (now instanceof Date) {
    const t = now.getTime();
    return Number.isFinite(t) ? t : Date.now();
  }
  if (typeof now === 'number' && Number.isFinite(now)) return now;
  if (typeof now === 'string' && now.trim()) {
    const t = Date.parse(now);
    if (Number.isFinite(t)) return t;
  }
  return Date.now();
}

function parseMs(raw, fallback = NaN) {
  if (!raw) return fallback;
  if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.getTime() : fallback;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : fallback;
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? t : fallback;
}

function roundMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function formatUsd(amount) {
  const n = roundMoney(Math.abs(Number(amount) || 0));
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function extractAmount(row) {
  if (!row || typeof row !== 'object') return 0;
  for (const val of [
    row.amount,
    row.amount_usd,
    row.metadata?.amount,
    row.metadata?.amount_usd,
    row.changes?.amount,
    row.changes?.amount_usd,
  ]) {
    const n = Number(val);
    if (Number.isFinite(n) && n !== 0) return roundMoney(n);
  }
  return 0;
}

function resolveActor(row) {
  if (!row || typeof row !== 'object') return 'Unknown Staff';
  const raw = row.staff_name
    || row.actor_name
    || row.voided_by
    || row.processed_by
    || row.authorized_by
    || row.ended_by
    || row.closed_by_name
    || row.closed_by
    || row.staff_id
    || row.user_id
    || row.metadata?.staff_name
    || row.metadata?.actor_name;
  const text = String(raw || '').trim();
  return text || 'Unknown Staff';
}

function inWindow(ms, nowMs, windowMs) {
  return Number.isFinite(ms) && ms >= nowMs - windowMs && ms <= nowMs + 5 * 60 * 1000;
}

/**
 * Pure deterministic unified 8-signal floor & cage anomaly detector.
 *
 * Returns `{ risk_score, risk_level, anomaly_count, anomalies, evaluated_counts }`.
 * Every anomaly carries both `category` and canonical `alert_key` so deep-links
 * from Needs Attention (`/commander/reports?panel=anomaly-radar&alert=<alert_key>`)
 * always resolve to the exact matching card.
 */
export function detectUnifiedAnomalies({
  cashTransactions = null,
  cashTx = null,
  auditLogs = [],
  compLogs = [],
  timeSessions = [],
  cageDrawerDiffs = [],
  timeClockEntries = [],
  timeZone = DEFAULT_TIME_ZONE,
  // Comp spikes are totalled per business day, the venue's rollover hour
  // included (r3 sweep 2026-12-11; was calendar midnight).
  rolloverHour = 0,
  thresholds = DEFAULT_DUAL_APPROVAL_THRESHOLDS,
  now = Date.now(),
  enforceRecentWindow = false,
  includeOffHours = true,
} = {}) {
  const nowMs = toNowMs(now);
  const fallbackDetectedAt = new Date(nowMs).toISOString();
  const resolvedCash = Array.isArray(cashTransactions)
    ? cashTransactions
    : (Array.isArray(cashTx) ? cashTx : []);
  const safeCash = resolvedCash.filter(Boolean);
  const safeAudit = Array.isArray(auditLogs) ? auditLogs.filter(Boolean) : [];
  const safeComps = Array.isArray(compLogs) ? compLogs.filter(Boolean) : [];
  const safeSessions = Array.isArray(timeSessions) ? timeSessions.filter(Boolean) : [];
  const safeDiffs = Array.isArray(cageDrawerDiffs) ? cageDrawerDiffs.filter(Boolean) : [];
  const safeClock = Array.isArray(timeClockEntries) ? timeClockEntries.filter(Boolean) : [];
  const normThresholds = normalizeDualApprovalThresholds(thresholds);
  const effectiveTimeZone = timeZone || DEFAULT_TIME_ZONE;

  const anomalies = [];

  // ── 1. Void / Refund / Cancellation Spikes (>= 3 by same staff in 24h OR >= $1,000 in 24h) ──
  const voidEvents = [];
  const voidEventsByActor = new Map();
  const seenVoidTargetIds = new Set();

  for (const txn of safeCash) {
    const typeText = String(txn.type || '').toLowerCase();
    const isVoid = Boolean(txn.voided_at) || /(void|refund|cancel)/.test(typeText);
    if (!isVoid) continue;
    const ts = txn.voided_at || txn.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, nowMs);
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    if (txn.id) seenVoidTargetIds.add(String(txn.id));
    const actor = resolveActor({
      staff_name: txn.staff_name,
      voided_by: txn.voided_by,
      processed_by: txn.processed_by,
      staff_id: txn.staff_id,
    });
    const ev = {
      ms: Number.isFinite(ms) ? ms : 0,
      iso: ts,
      actor,
      amount: Math.abs(extractAmount(txn)),
    };
    voidEvents.push(ev);
    if (!voidEventsByActor.has(actor)) voidEventsByActor.set(actor, []);
    voidEventsByActor.get(actor).push(ev);
  }

  for (const log of safeAudit) {
    const actionText = `${log.action || ''} ${log.action_category || ''}`.toLowerCase();
    if (!/(void|refund|cancel)/.test(actionText)) continue;
    if (log.target_id && seenVoidTargetIds.has(String(log.target_id))) continue;
    const ts = log.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, nowMs);
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    const actor = resolveActor(log);
    const ev = {
      ms: Number.isFinite(ms) ? ms : 0,
      iso: ts,
      actor,
      amount: Math.abs(extractAmount(log)),
    };
    voidEvents.push(ev);
    if (!voidEventsByActor.has(actor)) voidEventsByActor.set(actor, []);
    voidEventsByActor.get(actor).push(ev);
  }

  let actorVoidEmitted = false;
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
      if (windowCount > bestCount || (windowCount === bestCount && sum > bestTotal)) {
        bestCount = windowCount;
        bestLatestIso = sorted[j - 1]?.iso || fallbackDetectedAt;
        bestTotal = roundMoney(sum);
      }
    }
    if (bestCount >= VOID_SPIKE_COUNT_HIGH) {
      actorVoidEmitted = true;
      const isCritical = bestCount >= VOID_SPIKE_COUNT_CRITICAL || bestTotal >= VOID_SPIKE_USD_CRITICAL;
      anomalies.push({
        id: `repeated_voids:${actor}`,
        alert_key: 'void_spike',
        severity: isCritical ? 'critical' : 'warning',
        category: 'repeated_voids',
        title: 'Repeated Voids Or Refunds Detected',
        detail: `${actor} Processed ${bestCount} Void, Refund, Or Cancel Actions Within 24 Hours${bestTotal > 0 ? ` Totaling ${formatUsd(bestTotal)}` : ''}.`,
        recommended_action: 'Audit Void Receipts And Confirm Manager Dual-Approval Sign-Off',
        detected_at: bestLatestIso,
        metrics: {
          actor,
          top_actor: actor,
          count_24h: bestCount,
          top_actor_count: bestCount,
          total_count_24h: voidEvents.length,
          total_usd: bestTotal,
          total_usd_24h: bestTotal,
        },
      });
    }
  }

  if (!actorVoidEmitted && voidEvents.length > 0) {
    const sortedAll = [...voidEvents].sort((a, b) => a.ms - b.ms);
    let bestSum = 0;
    let bestCount = 0;
    let bestLatestIso = fallbackDetectedAt;
    for (let i = 0; i < sortedAll.length; i += 1) {
      let j = i;
      let sum = 0;
      while (j < sortedAll.length && (sortedAll[j].ms - sortedAll[i].ms) <= DAY_MS) {
        sum += sortedAll[j].amount;
        j += 1;
      }
      if (sum > bestSum) {
        bestSum = roundMoney(sum);
        bestCount = j - i;
        bestLatestIso = sortedAll[j - 1]?.iso || fallbackDetectedAt;
      }
    }
    if (bestSum >= VOID_SPIKE_USD_HIGH) {
      const isCritical = bestSum >= VOID_SPIKE_USD_CRITICAL;
      anomalies.push({
        id: 'repeated_voids:venue',
        alert_key: 'void_spike',
        severity: isCritical ? 'critical' : 'warning',
        category: 'repeated_voids',
        title: 'High-Severity Void Or Refund Spike',
        detail: `${bestCount} Voids Totaling ${formatUsd(bestSum)} Within 24 Hours.`,
        recommended_action: 'Audit Void Receipts And Confirm Manager Dual-Approval Sign-Off',
        detected_at: bestLatestIso,
        metrics: {
          total_count_24h: bestCount,
          total_usd: bestSum,
          total_usd_24h: bestSum,
        },
      });
    }
  }

  // ── 2. Manual Time-Billing Overrides / Waived Charges ──
  const overrideEvents = [];
  const seenOverrideSessionIds = new Set();

  for (const session of safeSessions) {
    const ts = session.ended_at || session.updated_at || session.started_at || session.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, nowMs);
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    const totalCharge = roundMoney(session.total_charge);
    const hasPaidField = session.amount_paid !== null && session.amount_paid !== undefined;
    const amountPaid = hasPaidField ? roundMoney(session.amount_paid) : totalCharge;
    const waived = roundMoney(Math.max(0, totalCharge - amountPaid));
    const isEndedOrPaidShort = hasPaidField && totalCharge > 0 && waived >= 1;
    const isManualFlag = Boolean(session.manual_override || session.override_reason);
    if (!isEndedOrPaidShort && !isManualFlag) continue;
    if (session.id) seenOverrideSessionIds.add(String(session.id));
    overrideEvents.push({
      ms: Number.isFinite(ms) ? ms : nowMs,
      iso: ts,
      actor: resolveActor(session),
      waived,
    });
  }

  for (const log of safeAudit) {
    const actionText = `${log.action || ''} ${log.target_type || ''} ${log.action_category || ''}`.toLowerCase();
    const isTimeAction = /(time_billing|time_session|seat_time|billing|table_session)/.test(actionText);
    const isOverride = /(override|waive|adjust|manual|zero|credit|discount)/.test(actionText);
    if (!isTimeAction || !isOverride) continue;
    if (log.target_id && seenOverrideSessionIds.has(String(log.target_id))) continue;
    const ts = log.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, nowMs);
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    const waived = Math.abs(
      Number(log.metadata?.waived_usd ?? log.metadata?.waived_amount ?? log.changes?.waived_usd ?? extractAmount(log)) || 0
    );
    overrideEvents.push({
      ms: Number.isFinite(ms) ? ms : nowMs,
      iso: ts,
      actor: resolveActor(log),
      waived: roundMoney(waived),
    });
  }

  if (overrideEvents.length > 0) {
    const totalWaived = roundMoney(overrideEvents.reduce((s, e) => s + e.waived, 0));
    const sortedOverrides = [...overrideEvents].sort((a, b) => a.ms - b.ms);
    const latestIso = sortedOverrides[sortedOverrides.length - 1]?.iso || fallbackDetectedAt;
    if (overrideEvents.length >= TIME_OVERRIDE_COUNT_HIGH || totalWaived >= TIME_OVERRIDE_WAIVED_USD_HIGH) {
      const isCritical = overrideEvents.length >= TIME_OVERRIDE_COUNT_CRITICAL || totalWaived >= TIME_OVERRIDE_WAIVED_USD_CRITICAL;
      anomalies.push({
        id: 'time_billing_override',
        alert_key: 'time_billing_override',
        severity: isCritical ? 'critical' : 'warning',
        category: 'time_billing_override',
        title: 'Manual Time-Billing Overrides Detected',
        detail: `${overrideEvents.length} Override${overrideEvents.length === 1 ? '' : 's'}${totalWaived > 0 ? ` · ${formatUsd(totalWaived)} Waived` : ''}.`,
        recommended_action: 'Audit Waived Time-Billing Sessions And Confirm Floor Supervisor Authorization',
        detected_at: latestIso,
        metrics: {
          override_count_24h: overrideEvents.length,
          waived_usd_24h: totalWaived,
        },
      });
    }
  }

  // ── 3. Unusual Comp Grant Bursts & Shift Spikes (STRICTLY excluding type === 'void' / reversals) ──
  const compShiftTotals = new Map();
  const compGrantEvents = [];
  const seenCompIds = new Set();

  const recordCompGrant = (amt, ts, ms, actor, sourceId = null) => {
    if (sourceId) seenCompIds.add(String(sourceId));
    const shiftKey = businessDateKey(ts, effectiveTimeZone, rolloverHour) || 'current_shift';
    const cur = compShiftTotals.get(shiftKey) || { total: 0, count: 0, latest: ts };
    cur.total = roundMoney(cur.total + amt);
    cur.count += 1;
    if (ts > cur.latest) cur.latest = ts;
    compShiftTotals.set(shiftKey, cur);
    compGrantEvents.push({ amt, ts, ms: Number.isFinite(ms) ? ms : nowMs, shiftKey, actor });
  };

  for (const txn of safeCash) {
    if (txn.voided_at) continue;
    const typeText = String(txn.type || '').toLowerCase();
    if (!typeText.includes('comp')) continue;
    if (COMP_NON_GRANT_RE.test(typeText)) continue;
    const rawAmt = extractAmount(txn);
    if (rawAmt <= 0) continue;
    const ts = txn.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, nowMs);
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    recordCompGrant(roundMoney(rawAmt), ts, ms, resolveActor(txn), txn.id ? `cash:${txn.id}` : null);
  }

  for (const row of safeComps) {
    const typeText = String(row.type || '').trim().toLowerCase();
    // Explicitly exclude comp void / reversal rows (including positive redemption reversals
    // logged with type === 'void') as well as redemptions, debits, and expirations.
    if (typeText === 'void' || isCompAwardReversal(row) || COMP_NON_GRANT_RE.test(typeText)) continue;
    const amt = Number(row.amount);
    if (!Number.isFinite(amt) || amt <= 0) continue;
    const ts = row.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, nowMs);
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    recordCompGrant(roundMoney(amt), ts, ms, resolveActor(row), row.id ? String(row.id) : null);
  }

  for (const log of safeAudit) {
    const actionText = `${log.action || ''} ${log.action_category || ''}`.toLowerCase();
    if (!actionText.includes('comp')) continue;
    if (COMP_NON_GRANT_RE.test(actionText) || /(view|list)/.test(actionText)) continue;
    if (log.target_id && seenCompIds.has(String(log.target_id))) continue;
    const ts = log.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, nowMs);
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    const amt = Math.abs(extractAmount(log));
    if (amt <= 0 && !/(grant|issue|award|credit)/.test(actionText)) continue;
    recordCompGrant(roundMoney(amt), ts, ms, resolveActor(log), log.target_id ? String(log.target_id) : null);
  }

  if (compGrantEvents.length > 0) {
    const shiftEntries = [...compShiftTotals.entries()];
    const avgShiftTotal = shiftEntries.length > 0
      ? shiftEntries.reduce((s, [, v]) => s + v.total, 0) / shiftEntries.length
      : 0;
    const avgSingleAward = compGrantEvents.reduce((s, c) => s + c.amt, 0) / compGrantEvents.length;

    let flaggedShift = null;
    for (const [shiftKey, info] of shiftEntries) {
      const exceedsShiftCap = info.total >= COMP_BURST_USD_HIGH;
      const exceedsTripleShiftAvg = shiftEntries.length >= 2 && avgShiftTotal > 0 && info.total > avgShiftTotal * 3;
      const maxSingleInShift = compGrantEvents
        .filter((c) => c.shiftKey === shiftKey)
        .reduce((m, c) => Math.max(m, c.amt), 0);
      const exceedsTripleAwardAvg = compGrantEvents.length >= 3 && avgSingleAward > 0 && maxSingleInShift > avgSingleAward * 3;
      if (exceedsShiftCap || exceedsTripleShiftAvg || exceedsTripleAwardAvg) {
        if (!flaggedShift || info.total > flaggedShift.total) {
          flaggedShift = { shiftKey, ...info, maxSingleInShift };
        }
      }
    }

    const sortedComps = [...compGrantEvents].sort((a, b) => a.ms - b.ms);
    let bestBurstCount = 0;
    let bestBurstTotal = 0;
    let bestBurstLatestIso = sortedComps[sortedComps.length - 1]?.ts || fallbackDetectedAt;
    for (let i = 0; i < sortedComps.length; i += 1) {
      let j = i;
      let sum = 0;
      while (j < sortedComps.length && (sortedComps[j].ms - sortedComps[i].ms) <= COMP_BURST_WINDOW_MS) {
        sum += sortedComps[j].amt;
        j += 1;
      }
      const count = j - i;
      if (count > bestBurstCount || (count === bestBurstCount && sum > bestBurstTotal)) {
        bestBurstCount = count;
        bestBurstTotal = roundMoney(sum);
        bestBurstLatestIso = sortedComps[j - 1]?.ts || fallbackDetectedAt;
      }
    }

    const totalCompUsd = roundMoney(sortedComps.reduce((s, e) => s + e.amt, 0));
    const hasBurst = bestBurstCount >= COMP_BURST_COUNT_HIGH || totalCompUsd >= COMP_BURST_USD_HIGH;

    if (flaggedShift || hasBurst) {
      const peakUsd = Math.max(flaggedShift?.total || 0, bestBurstTotal, totalCompUsd);
      const isCritical = (flaggedShift && flaggedShift.total >= COMP_BURST_USD_CRITICAL)
        || bestBurstCount >= COMP_BURST_COUNT_CRITICAL
        || peakUsd >= COMP_BURST_USD_CRITICAL;
      const detail = flaggedShift
        ? `Shift ${flaggedShift.shiftKey} Recorded ${formatUsd(flaggedShift.total)} Across ${flaggedShift.count} Comp Awards (Baseline Shift Average ${formatUsd(avgShiftTotal)}).`
        : `${bestBurstCount} Comp Grants In 2 Hr · ${formatUsd(bestBurstTotal || totalCompUsd)}.`;
      anomalies.push({
        id: flaggedShift ? `unusual_comp_spike:${flaggedShift.shiftKey}` : 'unusual_comp_spike:burst',
        alert_key: 'comp_burst',
        severity: isCritical ? 'critical' : 'warning',
        category: 'unusual_comp_spike',
        title: flaggedShift ? 'Unusual Comp Award Spike' : 'Unusual Comp Grant Burst Detected',
        detail,
        recommended_action: 'Verify Comp Authorizations Against Rated Player Hours And Manager Limits',
        detected_at: flaggedShift ? flaggedShift.latest : bestBurstLatestIso,
        metrics: {
          shift_key: flaggedShift?.shiftKey || null,
          shift_total_usd: flaggedShift?.total ?? totalCompUsd,
          award_count: flaggedShift?.count ?? sortedComps.length,
          average_shift_usd: roundMoney(avgShiftTotal),
          burst_count_2h: bestBurstCount,
          burst_usd_2h: bestBurstTotal,
          count_24h: sortedComps.length,
          total_usd_24h: totalCompUsd,
        },
      });
    }
  }

  // ── 4. Repeated Failed PIN / Security Lockouts ──
  const pinFailures = [];
  let lockoutTriggered = false;
  let latestAuthIso = fallbackDetectedAt;
  let latestAuthMs = 0;

  for (const log of safeAudit) {
    const actionText = `${log.action || ''} ${log.action_category || ''} ${log.target_type || ''}`.toLowerCase();
    const isAuthEvent = /(pin|auth|login|lockout|locked|passcode|session|mfa|2fa)/.test(actionText);
    if (!isAuthEvent) continue;
    const statusText = String(log.status || '').toLowerCase();
    const isLockout = /(lockout|locked_out|pin_locked|account_locked)/.test(actionText)
      || log.metadata?.locked_out === true
      || log.metadata?.reason === 'LOCKED_OUT';
    const isFailure = statusText === 'failure'
      || statusText === 'error'
      || /(failed|invalid_pin|pin_denied|denied|rejected|lockout|locked)/.test(actionText);
    if (!isFailure && !isLockout) continue;

    const ts = log.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, nowMs);
    if (isLockout && (!enforceRecentWindow || inWindow(ms, nowMs, DAY_MS))) {
      lockoutTriggered = true;
      if (ms > latestAuthMs) {
        latestAuthMs = ms;
        latestAuthIso = ts;
      }
    }
    if (!enforceRecentWindow || inWindow(ms, nowMs, PIN_FAILURE_WINDOW_MS)) {
      pinFailures.push({ ms: Number.isFinite(ms) ? ms : nowMs, iso: ts, actor: resolveActor(log), isLockout });
      if (ms > latestAuthMs) {
        latestAuthMs = ms;
        latestAuthIso = ts;
      }
    }
  }

  let peakPinFailures1h = pinFailures.length;
  if (!enforceRecentWindow && pinFailures.length > 0) {
    const sortedPin = [...pinFailures].sort((a, b) => a.ms - b.ms);
    peakPinFailures1h = 0;
    for (let i = 0; i < sortedPin.length; i += 1) {
      let j = i;
      while (j < sortedPin.length && (sortedPin[j].ms - sortedPin[i].ms) <= PIN_FAILURE_WINDOW_MS) {
        j += 1;
      }
      const count = j - i;
      if (count > peakPinFailures1h) {
        peakPinFailures1h = count;
        if (sortedPin[j - 1].ms >= latestAuthMs) {
          latestAuthMs = sortedPin[j - 1].ms;
          latestAuthIso = sortedPin[j - 1].iso;
        }
      }
    }
  }

  if (peakPinFailures1h >= PIN_FAILURE_COUNT_HIGH || lockoutTriggered) {
    const isCritical = peakPinFailures1h >= PIN_FAILURE_COUNT_CRITICAL || lockoutTriggered;
    anomalies.push({
      id: 'pin_lockout',
      alert_key: 'pin_lockout',
      severity: isCritical ? 'critical' : 'warning',
      category: 'pin_lockout',
      title: lockoutTriggered ? 'Security PIN Lockout Triggered' : 'Repeated Failed PIN Attempts',
      detail: lockoutTriggered && peakPinFailures1h < PIN_FAILURE_COUNT_HIGH
        ? 'Staff Terminal Lockout Triggered By Failed PIN Attempts.'
        : `${peakPinFailures1h} Failed Auth Attempt${peakPinFailures1h === 1 ? '' : 's'} Within 1 Hour${lockoutTriggered ? ' · Lockout Active' : ''}.`,
      recommended_action: 'Inspect Terminal Access Logs And Rotate Affected Staff PINs',
      detected_at: latestAuthIso,
      metrics: {
        failure_count_1h: peakPinFailures1h,
        lockout_triggered: lockoutTriggered,
      },
    });
  }

  // ── 5. Large Rapid Cash-Outs (single >= $5,000 OR >= 2 rapid cash-outs >= $2,500 in 30m) ──
  const cashOuts = [];
  for (const tx of safeCash) {
    if (tx.voided_at) continue;
    const typeText = String(tx.type || '').toLowerCase();
    if (typeText !== 'cash_out' && typeText !== 'payout') continue;
    const amt = Math.abs(extractAmount(tx));
    if (amt <= 0) continue;
    const ts = tx.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, nowMs);
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    cashOuts.push({
      ms: Number.isFinite(ms) ? ms : nowMs,
      iso: ts,
      amount: amt,
      player_name: tx.player_name || 'Walk-In',
      actor: resolveActor(tx),
    });
  }

  if (cashOuts.length > 0) {
    const sorted = [...cashOuts].sort((a, b) => a.ms - b.ms);
    let maxSingle = sorted[0];
    for (const c of sorted) {
      if (c.amount > maxSingle.amount) maxSingle = c;
    }

    const qualifying = sorted.filter((c) => c.amount >= RAPID_CASHOUT_BURST_ITEM_MIN);
    let bestBurst = [];
    let bestBurstSum = 0;
    for (let i = 0; i < qualifying.length; i += 1) {
      const burst = [qualifying[i]];
      let sum = qualifying[i].amount;
      for (let j = i + 1; j < qualifying.length && qualifying[j].ms - qualifying[i].ms <= RAPID_CASHOUT_BURST_WINDOW_MS; j += 1) {
        burst.push(qualifying[j]);
        sum += qualifying[j].amount;
      }
      if (burst.length > bestBurst.length || (burst.length === bestBurst.length && sum > bestBurstSum)) {
        bestBurst = burst;
        bestBurstSum = roundMoney(sum);
      }
    }

    const hasRapidBurst = bestBurst.length >= 2;
    const hasLargeSingle = maxSingle.amount >= RAPID_CASHOUT_SINGLE_HIGH;

    if (hasRapidBurst || hasLargeSingle) {
      const isCritical = maxSingle.amount >= RAPID_CASHOUT_SINGLE_CRITICAL || bestBurstSum >= RAPID_CASHOUT_SINGLE_CRITICAL;
      const detail = hasRapidBurst
        ? `${bestBurst.length} Rapid Cash-Outs Totaling ${formatUsd(bestBurstSum)} In 30 Min.`
        : `${formatUsd(maxSingle.amount)} Cash-Out (${maxSingle.player_name}).`;
      const detectedIso = hasRapidBurst
        ? bestBurst[bestBurst.length - 1].iso
        : maxSingle.iso;
      anomalies.push({
        id: 'rapid_cashout',
        alert_key: 'rapid_cashout',
        severity: isCritical ? 'critical' : 'warning',
        category: 'rapid_cashout',
        title: 'Large Rapid Cash-Out Activity',
        detail,
        recommended_action: 'Verify Player Cash-Out Receipts, Chip Source, And Title 31 CTR Filing Thresholds',
        detected_at: detectedIso,
        metrics: {
          burst_count_30m: bestBurst.length,
          burst_total_usd: bestBurstSum,
          max_single_usd: maxSingle.amount,
        },
      });
    }
  }

  // ── 6. Repeated Cage Cash Variance Pattern (> variance tolerance) ──
  const varianceTolerance = normThresholds.variance_tolerance_usd;
  const varianceHits = [];

  for (const diff of safeDiffs) {
    const rawVal = diff.variance
      ?? diff.cash_variance
      ?? diff.diff
      ?? diff.amount
      ?? diff.totals?.cash_variance;
    const n = Number(rawVal);
    if (!Number.isFinite(n)) continue;
    const at = diff.created_at || diff.close_date || fallbackDetectedAt;
    const ms = parseMs(at, nowMs);
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    if (Math.abs(n) > varianceTolerance) {
      varianceHits.push({
        amount: roundMoney(n),
        at,
        actor: resolveActor(diff),
      });
    }
  }

  for (const log of safeAudit) {
    const actionText = `${log.action || ''} ${log.action_category || ''}`.toLowerCase();
    if (!/(variance|drawer|blind_count|close_day|cage_count)/.test(actionText)) continue;
    const rawVal = log.metadata?.variance
      ?? log.metadata?.cash_variance
      ?? log.changes?.variance
      ?? log.changes?.cash_variance;
    const n = Number(rawVal);
    if (!Number.isFinite(n)) continue;
    const at = log.created_at || fallbackDetectedAt;
    const ms = parseMs(at, nowMs);
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    if (Math.abs(n) > varianceTolerance) {
      varianceHits.push({
        amount: roundMoney(n),
        at,
        actor: resolveActor(log),
      });
    }
  }

  if (varianceHits.length >= 2) {
    const maxAbs = varianceHits.reduce((m, v) => Math.max(m, Math.abs(v.amount)), 0);
    const netVariance = roundMoney(varianceHits.reduce((s, v) => s + v.amount, 0));
    const latest = varianceHits.map((v) => v.at).sort().pop() || fallbackDetectedAt;
    anomalies.push({
      id: 'cash_variance_pattern',
      alert_key: 'cash_variance_pattern',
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

  // ── 7. Off-Hours High-Value Cage Activity (>= $1,000 between 03:00 and 07:00 local time) ──
  if (includeOffHours) {
    const offHoursHits = [];

    for (const txn of safeCash) {
      const amt = Math.abs(extractAmount(txn));
      if (amt < 1000) continue;
      const ts = txn.created_at;
      const ms = parseMs(ts, NaN);
      if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
      const parts = ts ? zonedParts(ts, effectiveTimeZone) : null;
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
      const amt = Math.abs(extractAmount(log));
      if (amt < 1000) continue;
      const ts = log.created_at;
      const ms = parseMs(ts, NaN);
      if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
      const parts = ts ? zonedParts(ts, effectiveTimeZone) : null;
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
      const latest = offHoursHits.map((h) => h.at).sort().pop() || fallbackDetectedAt;
      anomalies.push({
        id: 'off_hours_cage_activity',
        alert_key: 'off_hours_cage_activity',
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
          timezone: effectiveTimeZone,
        },
      });
    }
  }

  // ── 8. Rapid High-Value Manual Adjustments (>= 2 events >= $2,500 within 15 minutes) ──
  const highValueAdjustments = [];

  for (const txn of safeCash) {
    const amt = Math.abs(extractAmount(txn));
    if (amt < 2500) continue;
    const text = `${txn.type || ''} ${txn.notes || ''}`.toLowerCase();
    if (!/(adjust|manual|override|fill|payout|correction|void)/.test(text)) continue;
    const ts = txn.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, NaN);
    if (!Number.isFinite(ms)) continue;
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    highValueAdjustments.push({ ms, iso: ts, amount: amt, actor: resolveActor(txn) });
  }

  for (const log of safeAudit) {
    const amt = Math.abs(extractAmount(log));
    if (amt < 2500) continue;
    const text = `${log.action || ''} ${log.action_category || ''}`.toLowerCase();
    if (!/(adjust|manual|override|fill|payout|correction|void)/.test(text)) continue;
    const ts = log.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, NaN);
    if (!Number.isFinite(ms)) continue;
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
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
        alert_key: 'rapid_high_value_adjustments',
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
      comp_logs: safeComps.length,
      time_sessions: safeSessions.length,
      cage_drawer_diffs: safeDiffs.length,
      time_clock_entries: safeClock.length,
    },
  };
}

/**
 * Pure real-time high-severity shrinkage & anomaly extractor for Needs Attention.
 * Built directly on top of `detectUnifiedAnomalies` so every Needs Attention alert
 * matches the exact same alert surfaced in Reports Hub's Anomaly Radar.
 */
export function extractHighSeverityAnomalies({
  cashTx = [],
  auditLogs = [],
  compLogs = [],
  timeSessions = [],
  cageDrawerDiffs = [],
  timeZone = null,
  rolloverHour = 0,
  thresholds = DEFAULT_DUAL_APPROVAL_THRESHOLDS,
  now = Date.now(),
} = {}) {
  const nowMs = toNowMs(now);
  const unified = detectUnifiedAnomalies({
    cashTransactions: cashTx,
    auditLogs,
    compLogs,
    timeSessions,
    cageDrawerDiffs,
    timeZone: timeZone || DEFAULT_TIME_ZONE,
    rolloverHour,
    thresholds,
    now: nowMs,
    enforceRecentWindow: true,
    includeOffHours: Boolean(timeZone),
  });

  // Deduplicate by alert_key (keeping highest severity & latest timestamp when
  // multiple actors triggered the same category).
  const byAlertKey = new Map();
  for (const item of unified.anomalies) {
    const key = item.alert_key || item.category;
    const isCritical = item.severity === 'critical';
    const severity = isCritical ? 'critical' : 'high';
    const rank = isCritical ? 0 : 1;
    const since = parseMs(item.detected_at, nowMs);
    const row = {
      id: `anomaly:${key}`,
      href: `${ANOMALY_RADAR_ROUTE}&alert=${encodeURIComponent(key)}`,
      label: item.title,
      detail: item.detail,
      severity,
      category: key,
      rank,
      since,
      metrics: item.metrics,
    };
    const existing = byAlertKey.get(key);
    if (!existing || row.rank < existing.rank || (row.rank === existing.rank && row.since > existing.since)) {
      byAlertKey.set(key, row);
    }
  }

  const alerts = [...byAlertKey.values()];
  alerts.sort((a, b) => a.rank - b.rank || (b.since || 0) - (a.since || 0));
  return alerts;
}

/**
 * Format critical missed-heartbeat / audit-chain alerts from systemHealthOps
 * into Needs Attention rows for manager / GM / owner / admin roles.
 */
export function formatMissedHeartbeatAttentionRows(alerts = []) {
  const safe = Array.isArray(alerts) ? alerts.filter(Boolean) : [];
  return safe
    .filter((a) => a.severity === 'critical' && (a.code === 'MISSED_HEARTBEAT' || a.code === 'AUDIT_CHAIN_BROKEN'))
    .map((alert) => {
      const id = String(alert.id || `heartbeat:${alert.job_name || 'ops'}`);
      const since = Date.parse(alert.detected_at || '') || 0;
      return {
        id,
        href: `${SYSTEM_HEALTH_ROUTE}?alert=${encodeURIComponent(id)}`,
        label: alert.title || 'Missed Operations Heartbeat',
        detail: alert.detail || 'Inspect System Info Live Operations Health',
        severity: 'critical',
        category: 'missed_heartbeat',
        rank: 0,
        since,
      };
    });
}
