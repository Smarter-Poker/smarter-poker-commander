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

export const PROMO_FRAUD_ANOMALY_SIGNALS = Object.freeze([
  'promo_threshold_structuring',
  'jackpot_manual_adjustment',
  'rapid_repeat_high_hand',
  'comp_print_then_void',
]);

export const ALL_ANOMALY_SIGNALS = Object.freeze([
  ...UNIFIED_ANOMALY_SIGNALS,
  ...PROMO_FRAUD_ANOMALY_SIGNALS,
]);

export const PROMO_STRUCTURING_CUTOFF_USD = 600;
export const PROMO_STRUCTURING_MIN_ITEM_USD = 300;
export const JACKPOT_MANUAL_ADJUSTMENT_MIN_CENTS = 10000;
export const RAPID_HIGH_HAND_COUNT_HIGH = 3;
export const RAPID_HIGH_HAND_WINDOW_MS = 6 * 60 * 60 * 1000;
export const COMP_PRINT_THEN_VOID_COUNT_HIGH = 2;
export const COMP_PRINT_THEN_VOID_WINDOW_MS = 15 * 60 * 1000;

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

const GENERIC_PLAYER_NAMES = new Set([
  '',
  'player',
  'unknown',
  'unknown player',
  'walk-in',
  'walk in',
  'guest',
  'anonymous',
  'winner',
]);

function resolvePlayerIdentity(row) {
  if (!row || typeof row !== 'object') return null;
  const rawId = row.player_id ?? row.member_id ?? null;
  const cleanId = rawId !== null && rawId !== undefined ? String(rawId).trim() : '';
  const cleanName = String(row.player_name || '').trim();
  if (cleanId) {
    return {
      key: `id:${cleanId}`,
      label: cleanName || `Player ${cleanId.slice(0, 8)}`,
    };
  }
  if (cleanName && !GENERIC_PLAYER_NAMES.has(cleanName.toLowerCase())) {
    return {
      key: `name:${cleanName.toLowerCase()}`,
      label: cleanName,
    };
  }
  return null;
}

function inWindow(ms, nowMs, windowMs) {
  return Number.isFinite(ms) && ms >= nowMs - windowMs && ms <= nowMs + 5 * 60 * 1000;
}

/** A jam or a lost slip explains one or two; five by one person in a day is worth a look. */
export const REPRINT_BURST_COUNT = 5;

/**
 * Pure deterministic unified floor, cage, promo & jackpot anomaly detector.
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
  promotionAwards = [],
  highHands = [],
  jackpotLedger = [],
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
  const safeAwards = Array.isArray(promotionAwards) ? promotionAwards.filter(Boolean) : [];
  const safeHighHands = Array.isArray(highHands) ? highHands.filter(Boolean) : [];
  const safeJackpotLedger = Array.isArray(jackpotLedger) ? jackpotLedger.filter(Boolean) : [];
  const normThresholds = normalizeDualApprovalThresholds(thresholds);
  const effectiveTimeZone = timeZone || DEFAULT_TIME_ZONE;

  const anomalies = [];

  // ── 0. Receipt Reprints (>= REPRINT_BURST_COUNT by the same person in 24h, 2026-12-24) ──
  const reprintsByActor = new Map();
  for (const log of safeAudit) {
    if (log.action !== 'receipt_reprint') continue;
    const ms = parseMs(log.created_at, nowMs);
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    const actor = resolveActor({ ...log, actor_name: log.actor_name || log.metadata?.actor_name });
    if (!reprintsByActor.has(actor)) reprintsByActor.set(actor, []);
    reprintsByActor.get(actor).push({ ms, iso: log.created_at });
  }
  for (const [actor, events] of reprintsByActor) {
    const sorted = [...events].sort((a, b) => a.ms - b.ms);
    let best = 0;
    let last = fallbackDetectedAt;
    for (let i = 0, j = 0; j < sorted.length; j += 1) {
      while (sorted[j].ms - sorted[i].ms > DAY_MS) i += 1;
      if (j - i + 1 > best) { best = j - i + 1; last = sorted[j].iso; }
    }
    if (best < REPRINT_BURST_COUNT) continue;
    anomalies.push({
      id: `receipt_reprints:${actor}`, alert_key: 'receipt_reprints', category: 'receipt_reprints',
      severity: best >= REPRINT_BURST_COUNT * 2 ? 'critical' : 'warning',
      title: 'Repeated Receipt Reprints Detected',
      detail: `${actor} Reprinted ${best} Receipts Within 24 Hours.`,
      recommended_action: 'Check The Reprinted Receipts Against The Transaction Log',
      detected_at: last, metrics: { actor, top_actor: actor, count_24h: best, top_actor_count: best },
    });
  }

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

  // ── 9. Promo & High-Hand Threshold Structuring (2+ sub-$600 payouts to same player on same business day summing >= $600) ──
  const linkedHighHandIds = new Set();
  for (const award of safeAwards) {
    if (String(award.status || '').trim().toLowerCase() !== 'paid') continue;
    const metaHhId = award?.metadata && typeof award.metadata === 'object' ? award.metadata.high_hand_id : null;
    if (metaHhId !== null && metaHhId !== undefined && String(metaHhId).trim()) {
      linkedHighHandIds.add(String(metaHhId).trim());
    }
    const noteMatch = /High Hand ID (\S+)/i.exec(String(award?.notes || ''));
    if (noteMatch && noteMatch[1]) {
      linkedHighHandIds.add(noteMatch[1].replace(/[.,;)]+$/, ''));
    }
  }

  const structuringBuckets = new Map();
  const addStructuringEvent = (identity, amt, ts, ms) => {
    if (!identity) return;
    if (amt < PROMO_STRUCTURING_MIN_ITEM_USD || amt >= PROMO_STRUCTURING_CUTOFF_USD) return;
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) return;
    const dayKey = businessDateKey(ts, effectiveTimeZone, rolloverHour) || 'current_day';
    const bucketKey = `${identity.key}|${dayKey}`;
    const existing = structuringBuckets.get(bucketKey) || {
      playerKey: identity.key,
      playerLabel: identity.label,
      dayKey,
      items: [],
    };
    existing.items.push({ amt, ts, ms });
    structuringBuckets.set(bucketKey, existing);
  };

  for (const award of safeAwards) {
    if (String(award.status || '').trim().toLowerCase() !== 'paid') continue;
    const amt = roundMoney(Math.max(0, Number(award.prize_value ?? award.amount) || 0));
    const ts = award.paid_at || award.updated_at || award.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, nowMs);
    addStructuringEvent(resolvePlayerIdentity(award), amt, ts, ms);
  }

  for (const hand of safeHighHands) {
    if (String(hand.status || '').trim().toLowerCase() !== 'paid') continue;
    if (hand.id !== undefined && hand.id !== null && linkedHighHandIds.has(String(hand.id))) continue;
    const amt = roundMoney(Math.max(0, Number(hand.prize_amount ?? hand.amount) || 0));
    const ts = hand.paid_at || hand.updated_at || hand.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, nowMs);
    addStructuringEvent(resolvePlayerIdentity(hand), amt, ts, ms);
  }

  for (const [bucketKey, bucket] of structuringBuckets.entries()) {
    if (bucket.items.length < 2) continue;
    const totalUsd = roundMoney(bucket.items.reduce((s, e) => s + e.amt, 0));
    if (totalUsd < PROMO_STRUCTURING_CUTOFF_USD) continue;
    const sortedItems = [...bucket.items].sort((a, b) => a.ms - b.ms);
    const latestIso = sortedItems[sortedItems.length - 1]?.ts || fallbackDetectedAt;
    const isCritical = totalUsd >= PROMO_STRUCTURING_CUTOFF_USD * 2 || bucket.items.length >= 3;
    anomalies.push({
      id: `promo_threshold_structuring:${bucketKey}`,
      alert_key: 'promo_threshold_structuring',
      severity: isCritical ? 'critical' : 'warning',
      category: 'promo_threshold_structuring',
      title: 'Promotional Payout Threshold Structuring',
      detail: `${bucket.playerLabel} Received ${bucket.items.length} Sub-Threshold Payouts On ${bucket.dayKey} Totaling ${formatUsd(totalUsd)} (Each Below $600 Cutoff).`,
      recommended_action: 'Audit Split Promotion Payouts For Dual-Custody Sign-Off And W-2G Compliance',
      detected_at: latestIso,
      metrics: {
        player_name: bucket.playerLabel,
        business_date: bucket.dayKey,
        payout_count: bucket.items.length,
        total_usd: totalUsd,
        cutoff_usd: PROMO_STRUCTURING_CUTOFF_USD,
      },
    });
  }

  // ── 10. Manual Jackpot Pool Adjustments (abs(amount_cents) >= 10000 OR 2+ adjustments in 24h) ──
  const jackpotAdjustments = [];
  for (const row of safeJackpotLedger) {
    const entryType = String(row.entry_type || '').trim().toLowerCase();
    if (entryType !== 'adjustment' && entryType !== 'adjust') continue;
    if (/^\[(TRANSFER_TO|TRANSFER_ROLLBACK):/i.test(String(row.notes || '').trim())) continue;
    const rawCents = row.amount_cents !== undefined && row.amount_cents !== null
      ? Math.round(Number(row.amount_cents))
      : Math.round((Number(row.amount) || 0) * 100);
    const absCents = Math.abs(Number.isFinite(rawCents) ? rawCents : 0);
    if (absCents === 0) continue;
    const ts = row.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, nowMs);
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    jackpotAdjustments.push({
      ms: Number.isFinite(ms) ? ms : nowMs,
      iso: ts,
      absCents,
      signedCents: rawCents,
      poolKey: String(row.pool_key || 'jackpot_pool'),
      actor: String(row.created_by || 'Manager').trim() || 'Manager',
    });
  }

  if (jackpotAdjustments.length > 0) {
    const sortedAdj = [...jackpotAdjustments].sort((a, b) => a.ms - b.ms);
    let peak24hCount = 0;
    for (let i = 0; i < sortedAdj.length; i += 1) {
      let j = i;
      while (j < sortedAdj.length && (sortedAdj[j].ms - sortedAdj[i].ms) <= DAY_MS) {
        j += 1;
      }
      if (j - i > peak24hCount) peak24hCount = j - i;
    }
    const largeAdjustments = sortedAdj.filter((e) => e.absCents >= JACKPOT_MANUAL_ADJUSTMENT_MIN_CENTS);
    if (largeAdjustments.length >= 1 || peak24hCount >= 2) {
      const totalAbsCents = sortedAdj.reduce((s, e) => s + e.absCents, 0);
      const maxAbsCents = sortedAdj.reduce((m, e) => Math.max(m, e.absCents), 0);
      const totalAbsUsd = roundMoney(totalAbsCents / 100);
      const maxAbsUsd = roundMoney(maxAbsCents / 100);
      const latestIso = sortedAdj[sortedAdj.length - 1]?.iso || fallbackDetectedAt;
      const isCritical = maxAbsCents >= 50000 || totalAbsCents >= 100000 || peak24hCount >= 3;
      anomalies.push({
        id: 'jackpot_manual_adjustment',
        alert_key: 'jackpot_manual_adjustment',
        severity: isCritical ? 'critical' : 'warning',
        category: 'jackpot_manual_adjustment',
        title: 'Manual Jackpot Pool Adjustment',
        detail: `${sortedAdj.length} Manual Jackpot Ledger Adjustment${sortedAdj.length === 1 ? '' : 's'} Flagged Totaling ${formatUsd(totalAbsUsd)} (Peak Single Adjustment ${formatUsd(maxAbsUsd)}).`,
        recommended_action: 'Require Owner Review Of Jackpot Ledger Adjustments And Dual-Custody Justification',
        detected_at: latestIso,
        metrics: {
          adjustment_count: sortedAdj.length,
          large_adjustment_count: largeAdjustments.length,
          peak_24h_count: peak24hCount,
          total_abs_cents: totalAbsCents,
          max_abs_cents: maxAbsCents,
          total_abs_usd: totalAbsUsd,
          max_abs_usd: maxAbsUsd,
        },
      });
    }
  }

  // ── 11. Rapid Repeat High-Hand Payout (same player OR same table winning 3+ paid high hands within 6h) ──
  const paidHandsForRepeat = [];
  for (let idx = 0; idx < safeHighHands.length; idx += 1) {
    const hand = safeHighHands[idx];
    if (String(hand.status || '').trim().toLowerCase() !== 'paid') continue;
    const ts = hand.paid_at || hand.updated_at || hand.created_at || fallbackDetectedAt;
    const ms = parseMs(ts, NaN);
    if (!Number.isFinite(ms)) continue;
    if (enforceRecentWindow && !inWindow(ms, nowMs, DAY_MS)) continue;
    const identity = resolvePlayerIdentity(hand);
    const rawTable = hand.table_number !== null && hand.table_number !== undefined && String(hand.table_number).trim() !== ''
      ? String(hand.table_number).trim()
      : (hand.table_id ? String(hand.table_id).trim() : '');
    paidHandsForRepeat.push({
      uid: hand.id !== undefined && hand.id !== null ? String(hand.id) : `hh-idx-${idx}`,
      ms,
      iso: ts,
      amount: roundMoney(Math.max(0, Number(hand.prize_amount ?? hand.amount) || 0)),
      playerKey: identity?.key || null,
      playerLabel: identity?.label || null,
      tableKey: rawTable ? `table:${rawTable}` : null,
      tableLabel: rawTable ? `Table ${rawTable}` : null,
    });
  }

  const findBest6hWindow = (list) => {
    const sorted = [...list].sort((a, b) => a.ms - b.ms);
    let best = [];
    let bestSum = 0;
    for (let i = 0; i < sorted.length; i += 1) {
      const win = [];
      let sum = 0;
      for (let j = i; j < sorted.length && (sorted[j].ms - sorted[i].ms) <= RAPID_HIGH_HAND_WINDOW_MS; j += 1) {
        win.push(sorted[j]);
        sum += sorted[j].amount;
      }
      if (win.length > best.length || (win.length === best.length && sum > bestSum)) {
        best = win;
        bestSum = roundMoney(sum);
      }
    }
    return { best, bestSum };
  };

  const handsByPlayer = new Map();
  const handsByTable = new Map();
  for (const h of paidHandsForRepeat) {
    if (h.playerKey) {
      if (!handsByPlayer.has(h.playerKey)) handsByPlayer.set(h.playerKey, []);
      handsByPlayer.get(h.playerKey).push(h);
    }
    if (h.tableKey) {
      if (!handsByTable.has(h.tableKey)) handsByTable.set(h.tableKey, []);
      handsByTable.get(h.tableKey).push(h);
    }
  }

  const emittedRepeatSignatures = new Set();
  for (const [playerKey, list] of handsByPlayer.entries()) {
    const { best, bestSum } = findBest6hWindow(list);
    if (best.length < RAPID_HIGH_HAND_COUNT_HIGH) continue;
    const sig = best.map((h) => h.uid).sort().join('|');
    emittedRepeatSignatures.add(sig);
    const sameTable = best.every((h) => h.tableLabel && h.tableLabel === best[0].tableLabel) ? best[0].tableLabel : null;
    const playerLabel = best[0].playerLabel || 'Player';
    const latestIso = best[best.length - 1]?.iso || fallbackDetectedAt;
    const isCritical = best.length >= 4 || bestSum >= 1500;
    anomalies.push({
      id: `rapid_repeat_high_hand:player:${playerKey}`,
      alert_key: 'rapid_repeat_high_hand',
      severity: isCritical ? 'critical' : 'warning',
      category: 'rapid_repeat_high_hand',
      title: 'Rapid Repeat High-Hand Payouts',
      detail: `${playerLabel}${sameTable ? ` At ${sameTable}` : ''} Won ${best.length} Paid High Hands Within 6 Hours Totaling ${formatUsd(bestSum)}.`,
      recommended_action: 'Inspect Table Surveillance, Felt Proof Photos, And Dealer Rotation History',
      detected_at: latestIso,
      metrics: {
        scope: sameTable ? 'player_and_table' : 'player',
        player_name: playerLabel,
        table_label: sameTable,
        count_6h: best.length,
        total_usd: bestSum,
        window_hours: 6,
      },
    });
  }

  for (const [tableKey, list] of handsByTable.entries()) {
    const { best, bestSum } = findBest6hWindow(list);
    if (best.length < RAPID_HIGH_HAND_COUNT_HIGH) continue;
    const sig = best.map((h) => h.uid).sort().join('|');
    if (emittedRepeatSignatures.has(sig)) continue;
    emittedRepeatSignatures.add(sig);
    const tableLabel = best[0].tableLabel || tableKey;
    const latestIso = best[best.length - 1]?.iso || fallbackDetectedAt;
    const isCritical = best.length >= 4 || bestSum >= 1500;
    anomalies.push({
      id: `rapid_repeat_high_hand:table:${tableKey}`,
      alert_key: 'rapid_repeat_high_hand',
      severity: isCritical ? 'critical' : 'warning',
      category: 'rapid_repeat_high_hand',
      title: 'Rapid Repeat High-Hand Payouts',
      detail: `${tableLabel} Recorded ${best.length} Paid High Hands Within 6 Hours Totaling ${formatUsd(bestSum)}.`,
      recommended_action: 'Inspect Table Surveillance, Felt Proof Photos, And Dealer Rotation History',
      detected_at: latestIso,
      metrics: {
        scope: 'table',
        player_name: null,
        table_label: tableLabel,
        count_6h: best.length,
        total_usd: bestSum,
        window_hours: 6,
      },
    });
  }

  // ── 12. Comp Print-Then-Void Pattern (same staff issuing/redeeming & voiding 2+ comps within 15 min in 24h) ──
  const UUID_LIKE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const resolveCompActorKey = (row) => {
    const raw = row.processed_by || row.authorized_by || row.staff_name || row.actor_name;
    const text = String(raw || '').trim();
    return text || 'Unknown Staff';
  };
  const resolveCompActorLabel = (row) => {
    const candidates = [row.staff_name, row.actor_name, row.authorized_by, row.processed_by]
      .map((v) => String(v || '').trim())
      .filter(Boolean);
    const nonUuid = candidates.find((c) => !UUID_LIKE_RE.test(c));
    return nonUuid || candidates[0] || 'Unknown Staff';
  };
  const compOriginals = [];
  const compOriginalsById = new Map();
  const compVoidRows = [];
  for (let idx = 0; idx < safeComps.length; idx += 1) {
    const row = safeComps[idx];
    const typeText = String(row.type || '').trim().toLowerCase();
    const ts = row.created_at || null;
    const ms = parseMs(ts, NaN);
    if (!Number.isFinite(ms)) continue;
    const actor = resolveCompActorKey(row);
    const actorLabel = resolveCompActorLabel(row);
    const amt = roundMoney(Math.abs(Number(row.amount) || 0));
    const uid = row.id !== undefined && row.id !== null ? String(row.id) : `comp-idx-${idx}`;
    if (typeText === 'void') {
      compVoidRows.push({
        uid,
        ms,
        iso: ts,
        actor,
        actorLabel,
        amount: amt,
        memberId: row.member_id !== undefined && row.member_id !== null ? String(row.member_id) : null,
        notes: String(row.notes || ''),
      });
    } else if (typeText !== 'expired') {
      const orig = {
        uid,
        ms,
        iso: ts,
        actor,
        actorLabel,
        amount: amt,
        memberId: row.member_id !== undefined && row.member_id !== null ? String(row.member_id) : null,
        type: typeText || 'award',
      };
      compOriginals.push(orig);
      if (row.id !== undefined && row.id !== null) compOriginalsById.set(String(row.id), orig);
    }
  }

  const sortedCompVoids = [...compVoidRows].sort((a, b) => a.ms - b.ms);
  const consumedCompOriginalUids = new Set();
  const printThenVoidByActor = new Map();

  for (const v of sortedCompVoids) {
    if (!v.actor || v.actor === 'Unknown Staff') continue;
    if (enforceRecentWindow && !inWindow(v.ms, nowMs, DAY_MS)) continue;

    let matchedOrig = null;
    const refMatch = /VOID-REF:(\S+)/i.exec(v.notes);
    if (refMatch && refMatch[1]) {
      const candidate = compOriginalsById.get(refMatch[1]);
      if (
        candidate
        && !consumedCompOriginalUids.has(candidate.uid)
        && candidate.actor === v.actor
        && v.ms >= candidate.ms
        && (v.ms - candidate.ms) <= COMP_PRINT_THEN_VOID_WINDOW_MS
      ) {
        matchedOrig = candidate;
      }
    } else {
      let bestDelta = Infinity;
      for (const candidate of compOriginals) {
        if (consumedCompOriginalUids.has(candidate.uid)) continue;
        if (candidate.actor !== v.actor) continue;
        if (v.memberId && candidate.memberId && candidate.memberId !== v.memberId) continue;
        if (v.amount > 0 && candidate.amount > 0 && Math.abs(candidate.amount - v.amount) >= 0.01) continue;
        const delta = v.ms - candidate.ms;
        if (delta >= 0 && delta <= COMP_PRINT_THEN_VOID_WINDOW_MS && delta < bestDelta) {
          bestDelta = delta;
          matchedOrig = candidate;
        }
      }
    }

    if (!matchedOrig) continue;
    consumedCompOriginalUids.add(matchedOrig.uid);
    const displayLabel = (!UUID_LIKE_RE.test(v.actorLabel) && v.actorLabel !== 'Unknown Staff')
      ? v.actorLabel
      : (!UUID_LIKE_RE.test(matchedOrig.actorLabel) && matchedOrig.actorLabel !== 'Unknown Staff'
        ? matchedOrig.actorLabel
        : v.actorLabel);
    if (!printThenVoidByActor.has(v.actor)) {
      printThenVoidByActor.set(v.actor, { label: displayLabel, pairs: [] });
    } else if (UUID_LIKE_RE.test(printThenVoidByActor.get(v.actor).label) && !UUID_LIKE_RE.test(displayLabel)) {
      printThenVoidByActor.get(v.actor).label = displayLabel;
    }
    printThenVoidByActor.get(v.actor).pairs.push({
      ms: v.ms,
      iso: v.iso,
      amount: Math.max(matchedOrig.amount, v.amount),
      origUid: matchedOrig.uid,
    });
  }

  for (const [actorKey, entry] of printThenVoidByActor.entries()) {
    const actorDisplay = entry.label || actorKey;
    const sortedPairs = [...entry.pairs].sort((a, b) => a.ms - b.ms);
    let bestCount = 0;
    let bestTotal = 0;
    let bestLatestIso = fallbackDetectedAt;
    for (let i = 0; i < sortedPairs.length; i += 1) {
      let j = i;
      let sum = 0;
      while (j < sortedPairs.length && (sortedPairs[j].ms - sortedPairs[i].ms) <= DAY_MS) {
        sum += sortedPairs[j].amount;
        j += 1;
      }
      const winCount = j - i;
      if (winCount > bestCount || (winCount === bestCount && sum > bestTotal)) {
        bestCount = winCount;
        bestTotal = roundMoney(sum);
        bestLatestIso = sortedPairs[j - 1]?.iso || fallbackDetectedAt;
      }
    }
    if (bestCount >= COMP_PRINT_THEN_VOID_COUNT_HIGH) {
      const isCritical = bestCount >= 3 || bestTotal >= 200;
      anomalies.push({
        id: `comp_print_then_void:${actorKey}`,
        alert_key: 'comp_print_then_void',
        severity: isCritical ? 'critical' : 'warning',
        category: 'comp_print_then_void',
        title: 'Comp Print-Then-Void Pattern',
        detail: `${actorDisplay} Issued Or Redeemed And Voided ${bestCount} Comps Within 15 Minutes In 24 Hours Totaling ${formatUsd(bestTotal)}.`,
        recommended_action: 'Audit Voided Comp Vouchers, Point-Of-Sale Receipts, And Staff Comp Permissions',
        detected_at: bestLatestIso,
        metrics: {
          actor: actorDisplay,
          actor_id: actorKey,
          count_24h: bestCount,
          total_usd: bestTotal,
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
      promotion_awards: safeAwards.length,
      high_hands: safeHighHands.length,
      jackpot_ledger: safeJackpotLedger.length,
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
  promotionAwards = [],
  highHands = [],
  jackpotLedger = [],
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
    promotionAwards,
    highHands,
    jackpotLedger,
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


export const SUBTHRESHOLD_VOID_MIN_USD = 1000;
export const SUBTHRESHOLD_VOID_MAX_USD = 2999.99;
export const SUBTHRESHOLD_VOID_WINDOW_HOURS = 4;
export const SUBTHRESHOLD_VOID_MIN_COUNT = 2;

function localHourInZone(dateInput, timeZone = 'America/Chicago') {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
  if (Number.isNaN(d.getTime())) return 12;
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      hour12: false,
      timeZone: timeZone || 'America/Chicago',
    });
    const h = parseInt(fmt.format(d), 10);
    return Number.isFinite(h) ? (h === 24 ? 0 : h) : d.getUTCHours();
  } catch {
    return d.getUTCHours();
  }
}

/**
 * Pure evaluator for repeated sub-threshold voids by the same staff member in 4h.
 */
export function evaluateSubThresholdVoidCluster(
  recentVoids = [],
  {
    staffId,
    currentAmount,
    currentTxId = null,
    nowMs = Date.now(),
  } = {},
) {
  const amt = Number(currentAmount);
  if (!Number.isFinite(amt) || amt < SUBTHRESHOLD_VOID_MIN_USD || amt > SUBTHRESHOLD_VOID_MAX_USD) {
    return { triggered: false, count: 0, totalAmountUsd: 0 };
  }
  const cutoffMs = nowMs - SUBTHRESHOLD_VOID_WINDOW_HOURS * 3_600_000;
  const matching = [];
  const seenIds = new Set();

  for (const row of Array.isArray(recentVoids) ? recentVoids : []) {
    if (!row) continue;
    const rowAmt = Number(row.amount);
    if (!Number.isFinite(rowAmt) || rowAmt < SUBTHRESHOLD_VOID_MIN_USD || rowAmt > SUBTHRESHOLD_VOID_MAX_USD) {
      continue;
    }
    if (staffId && row.processed_by && String(row.processed_by) !== String(staffId)) {
      continue;
    }
    const stamp = Date.parse(String(row.voided_at || row.created_at || ''));
    if (Number.isFinite(stamp) && stamp < cutoffMs) continue;
    if (row.id) seenIds.add(String(row.id));
    matching.push(rowAmt);
  }

  if (!currentTxId || !seenIds.has(String(currentTxId))) {
    matching.push(amt);
  }

  const totalAmountUsd = Math.round(matching.reduce((s, v) => s + v, 0) * 100) / 100;
  return {
    triggered: matching.length >= SUBTHRESHOLD_VOID_MIN_COUNT,
    count: matching.length,
    totalAmountUsd,
  };
}

/**
 * Pure evaluator for off-hours comp or card-time edits.
 */
export function detectOffHoursEditAnomaly({
  occurredAt = new Date(),
  timeZone = 'America/Chicago',
  roomOpen = null,
  deadHoursStart = 3,
  deadHoursEnd = 8,
} = {}) {
  const hour = localHourInZone(occurredAt, timeZone);
  const inDeadWindow = hour >= deadHoursStart && hour < deadHoursEnd;
  if (roomOpen === false) {
    return {
      triggered: true,
      localHour: hour,
      reason: 'Edit Executed While Poker Room Is Marked Closed',
    };
  }
  if (inDeadWindow && roomOpen !== true) {
    return {
      triggered: true,
      localHour: hour,
      reason: `Edit Executed During Overnight Closed Window (${String(hour).padStart(2, '0')}:00 Local Time)`,
    };
  }
  return { triggered: false, localHour: hour, reason: null };
}

/**
 * Inspect a cashier void or off-hours comp action and insert an owner fraud alert
 * into `commander_notifications` when triggered. Never throws.
 */
export async function checkAndRecordCashierFraudAlerts(supabase, {
  venueId,
  actorStaff,
  actionKind, // 'void' | 'comp_edit' | 'time_edit'
  amount = 0,
  transactionId = null,
  timeZone = 'America/Chicago',
  roomOpen = null,
  nowMs = Date.now(),
} = {}) {
  try {
    if (!supabase || typeof supabase.from !== 'function' || !venueId) {
      return { alerted: false };
    }
    const numericVenueId = Number(venueId);
    const safeVenueId = Number.isInteger(numericVenueId) && numericVenueId > 0 ? numericVenueId : venueId;
    const staffId = actorStaff?.id || null;
    const staffName = actorStaff?.display_name || actorStaff?.name || 'Staff Member';

    if (actionKind === 'void') {
      const amt = Number(amount);
      if (!Number.isFinite(amt) || amt < SUBTHRESHOLD_VOID_MIN_USD || amt > SUBTHRESHOLD_VOID_MAX_USD) {
        return { alerted: false };
      }

      const sinceIso = new Date(nowMs - SUBTHRESHOLD_VOID_WINDOW_HOURS * 3_600_000).toISOString();
      let q = supabase
        .from('commander_cash_transactions')
        .select('id, amount, processed_by, voided_at, created_at')
        .eq('venue_id', safeVenueId)
        .gte('voided_at', sinceIso)
        .gte('amount', SUBTHRESHOLD_VOID_MIN_USD)
        .lt('amount', 3000);
      if (staffId && typeof q?.eq === 'function') q = q.eq('processed_by', staffId);
      if (typeof q?.limit === 'function') q = q.limit(25);
      const recentRes = await q;
      const rows = !recentRes?.error && Array.isArray(recentRes?.data) ? recentRes.data : [];

      const verdict = evaluateSubThresholdVoidCluster(rows, {
        staffId,
        currentAmount: amt,
        currentTxId: transactionId,
        nowMs,
      });

      if (!verdict.triggered) return { alerted: false };

      const { error: voidAlertErr } = await supabase.from('commander_notifications').insert({
        venue_id: safeVenueId,
        channel: 'in_app',
        notification_type: 'custom',
        title: 'Owner Structuring Alert: Repeated Sub-Threshold Voids',
        message: `${staffName} Processed ${verdict.count} Voids Between $1,000 And $2,999 In 4 Hours (Total $${verdict.totalAmountUsd.toFixed(2)}).`,
        status: 'pending',
        metadata: {
          alert_kind: 'owner_structuring_void_alert',
          restricted_to_roles: ['owner', 'manager'],
          severity: 'high',
          alert_code: 'SUBTHRESHOLD_VOID_STRUCTURING',
          staff_id: staffId,
          staff_name: staffName,
          void_count_4h: verdict.count,
          total_void_amount_usd: verdict.totalAmountUsd,
          latest_transaction_id: transactionId,
        },
      });
      if (voidAlertErr) return { alerted: false };

      return { alerted: true, code: 'SUBTHRESHOLD_VOID_STRUCTURING', verdict };
    }

    if (actionKind === 'comp_edit' || actionKind === 'time_edit') {
      let resolvedRoomOpen = roomOpen;
      if (resolvedRoomOpen === null || resolvedRoomOpen === undefined) {
        const setRes = await supabase
          .from('commander_venue_settings')
          .select('room_open')
          .eq('venue_id', safeVenueId)
          .maybeSingle();
        if (!setRes?.error && setRes?.data && typeof setRes.data.room_open === 'boolean') {
          resolvedRoomOpen = setRes.data.room_open;
        }
      }
      const offHours = detectOffHoursEditAnomaly({
        occurredAt: new Date(nowMs),
        timeZone,
        roomOpen: resolvedRoomOpen,
      });
      if (!offHours.triggered) return { alerted: false };

      const { error: offAlertErr } = await supabase.from('commander_notifications').insert({
        venue_id: safeVenueId,
        channel: 'in_app',
        notification_type: 'custom',
        title: 'Owner Fraud Watch: Off-Hours Balance Edit',
        message: `${staffName} Executed ${actionKind === 'comp_edit' ? 'Comp Adjustment' : 'Card-Time Edit'} (${amount}) While Room Closed / Off-Hours.`,
        status: 'pending',
        metadata: {
          alert_kind: 'owner_off_hours_edit_alert',
          restricted_to_roles: ['owner', 'manager'],
          severity: 'high',
          alert_code: 'OFF_HOURS_BALANCE_EDIT',
          staff_id: staffId,
          staff_name: staffName,
          edit_kind: actionKind,
          amount,
          reason: offHours.reason,
        },
      });
      if (offAlertErr) return { alerted: false };

      return { alerted: true, code: 'OFF_HOURS_BALANCE_EDIT', verdict: offHours };
    }

    return { alerted: false };
  } catch {
    return { alerted: false };
  }
}
