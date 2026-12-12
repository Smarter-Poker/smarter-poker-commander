/**
 * Real-Time Shrinkage & High-Severity Anomaly Alerts (R4 Item #13)
 *
 * Pure, deterministic extractor that converts real-time cage, audit, comp,
 * time-billing, and system-heartbeat telemetry into high-severity Needs
 * Attention alert items for manager / GM / owner / admin roles.
 *
 * Links anomaly items straight to /commander/reports (Anomaly Radar) and
 * missed-heartbeat critical alerts to /commander/system-info.
 */

export const ANOMALY_ALERT_ROLES = Object.freeze(['owner', 'manager', 'gm', 'admin']);
export const ANOMALY_RADAR_ROUTE = '/commander/reports?panel=anomaly-radar';
export const SYSTEM_HEALTH_ROUTE = '/commander/system-info';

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

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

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

function parseMs(raw, fallback) {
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
  const raw = row.actor_name
    || row.staff_name
    || row.voided_by
    || row.processed_by
    || row.authorized_by
    || row.ended_by
    || row.staff_id
    || row.user_id
    || row.metadata?.actor_name
    || row.metadata?.staff_name;
  const text = String(raw || '').trim();
  return text || 'Unknown Staff';
}

function inWindow(ms, nowMs, windowMs) {
  return Number.isFinite(ms) && ms >= nowMs - windowMs && ms <= nowMs + 5 * 60 * 1000;
}

/**
 * Pure real-time high-severity shrinkage & anomaly extractor.
 *
 * Detects:
 *  1. Void / refund spikes
 *  2. Manual time-billing overrides / waived charges
 *  3. Unusual comp grant bursts
 *  4. Repeated failed PIN / security lockouts
 *  5. Large rapid cash-outs
 *
 * Returns an array of Needs Attention rows sorted critical first, then high.
 */
export function extractHighSeverityAnomalies({
  cashTx = [],
  auditLogs = [],
  compLogs = [],
  timeSessions = [],
  now = Date.now(),
} = {}) {
  const nowMs = toNowMs(now);
  const safeCash = Array.isArray(cashTx) ? cashTx.filter(Boolean) : [];
  const safeAudit = Array.isArray(auditLogs) ? auditLogs.filter(Boolean) : [];
  const safeComps = Array.isArray(compLogs) ? compLogs.filter(Boolean) : [];
  const safeSessions = Array.isArray(timeSessions) ? timeSessions.filter(Boolean) : [];

  const alerts = [];

  // ── 1. Void / Refund Spikes (last 24h) ──
  const voidEvents = [];
  const seenVoidIds = new Set();
  for (const tx of safeCash) {
    const typeText = String(tx.type || '').toLowerCase();
    const isVoid = Boolean(tx.voided_at) || /(void|refund|cancel)/.test(typeText);
    if (!isVoid) continue;
    const ms = parseMs(tx.voided_at || tx.created_at, nowMs);
    if (!inWindow(ms, nowMs, DAY_MS)) continue;
    if (tx.id) seenVoidIds.add(String(tx.id));
    voidEvents.push({
      ms,
      actor: resolveActor(tx),
      amount: Math.abs(extractAmount(tx)),
    });
  }
  for (const log of safeAudit) {
    const actionText = `${log.action || ''} ${log.action_category || ''}`.toLowerCase();
    if (!/(void|refund|cancel)/.test(actionText)) continue;
    if (log.target_id && seenVoidIds.has(String(log.target_id))) continue;
    const ms = parseMs(log.created_at, nowMs);
    if (!inWindow(ms, nowMs, DAY_MS)) continue;
    voidEvents.push({
      ms,
      actor: resolveActor(log),
      amount: Math.abs(extractAmount(log)),
    });
  }

  if (voidEvents.length > 0) {
    const byActor = new Map();
    let totalVoidUsd = 0;
    let latestVoidMs = 0;
    for (const ev of voidEvents) {
      totalVoidUsd = roundMoney(totalVoidUsd + ev.amount);
      if (ev.ms > latestVoidMs) latestVoidMs = ev.ms;
      const cur = byActor.get(ev.actor) || { count: 0, total: 0, latest: 0 };
      cur.count += 1;
      cur.total = roundMoney(cur.total + ev.amount);
      if (ev.ms > cur.latest) cur.latest = ev.ms;
      byActor.set(ev.actor, cur);
    }
    let topActor = null;
    for (const [actor, stats] of byActor.entries()) {
      if (!topActor || stats.count > topActor.count || (stats.count === topActor.count && stats.total > topActor.total)) {
        topActor = { actor, ...stats };
      }
    }
    const actorCount = topActor?.count || 0;
    if (actorCount >= VOID_SPIKE_COUNT_HIGH || totalVoidUsd >= VOID_SPIKE_USD_HIGH) {
      const isCritical = actorCount >= VOID_SPIKE_COUNT_CRITICAL || totalVoidUsd >= VOID_SPIKE_USD_CRITICAL;
      const severity = isCritical ? 'critical' : 'high';
      const detail = actorCount >= VOID_SPIKE_COUNT_HIGH
        ? `${topActor.actor} · ${actorCount} Voids${topActor.total > 0 ? ` (${formatUsd(topActor.total)})` : ''} In 24 Hr`
        : `${voidEvents.length} Voids Totaling ${formatUsd(totalVoidUsd)} In 24 Hr`;
      alerts.push({
        id: 'anomaly:void_spike',
        href: `${ANOMALY_RADAR_ROUTE}&alert=void_spike`,
        label: 'High-Severity Void Or Refund Spike',
        detail,
        severity,
        category: 'void_spike',
        rank: isCritical ? 0 : 1,
        since: latestVoidMs || nowMs,
        metrics: {
          top_actor: topActor?.actor || null,
          top_actor_count: actorCount,
          total_count_24h: voidEvents.length,
          total_usd_24h: totalVoidUsd,
        },
      });
    }
  }

  // ── 2. Manual Time-Billing Overrides (last 24h) ──
  const overrideEvents = [];
  const seenOverrideSessionIds = new Set();
  for (const session of safeSessions) {
    const ms = parseMs(session.ended_at || session.updated_at || session.started_at || session.created_at, nowMs);
    if (!inWindow(ms, nowMs, DAY_MS)) continue;
    const totalCharge = roundMoney(session.total_charge);
    const hasPaidField = session.amount_paid !== null && session.amount_paid !== undefined;
    const amountPaid = hasPaidField ? roundMoney(session.amount_paid) : totalCharge;
    const waived = roundMoney(Math.max(0, totalCharge - amountPaid));
    const isEndedOrPaidShort = hasPaidField && totalCharge > 0 && waived >= 1;
    const isManualFlag = Boolean(session.manual_override || session.override_reason);
    if (!isEndedOrPaidShort && !isManualFlag) continue;
    if (session.id) seenOverrideSessionIds.add(String(session.id));
    overrideEvents.push({
      ms,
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
    const ms = parseMs(log.created_at, nowMs);
    if (!inWindow(ms, nowMs, DAY_MS)) continue;
    const waived = Math.abs(
      Number(log.metadata?.waived_usd ?? log.metadata?.waived_amount ?? log.changes?.waived_usd ?? extractAmount(log)) || 0
    );
    overrideEvents.push({
      ms,
      actor: resolveActor(log),
      waived: roundMoney(waived),
    });
  }

  if (overrideEvents.length > 0) {
    const totalWaived = roundMoney(overrideEvents.reduce((s, e) => s + e.waived, 0));
    const latestMs = overrideEvents.reduce((m, e) => Math.max(m, e.ms), 0);
    if (overrideEvents.length >= TIME_OVERRIDE_COUNT_HIGH || totalWaived >= TIME_OVERRIDE_WAIVED_USD_HIGH) {
      const isCritical = overrideEvents.length >= TIME_OVERRIDE_COUNT_CRITICAL || totalWaived >= TIME_OVERRIDE_WAIVED_USD_CRITICAL;
      const severity = isCritical ? 'critical' : 'high';
      alerts.push({
        id: 'anomaly:time_billing_override',
        href: `${ANOMALY_RADAR_ROUTE}&alert=time_billing_override`,
        label: 'Manual Time-Billing Overrides Detected',
        detail: `${overrideEvents.length} Override${overrideEvents.length === 1 ? '' : 's'}${totalWaived > 0 ? ` · ${formatUsd(totalWaived)} Waived` : ''}`,
        severity,
        category: 'time_billing_override',
        rank: isCritical ? 0 : 1,
        since: latestMs || nowMs,
        metrics: {
          override_count_24h: overrideEvents.length,
          waived_usd_24h: totalWaived,
        },
      });
    }
  }

  // ── 3. Unusual Comp Grant Bursts (2h sliding burst or 24h total) ──
  const compGrantEvents = [];
  const seenCompIds = new Set();
  for (const row of safeComps) {
    const typeText = String(row.type || '').toLowerCase();
    if (/(redeem|debit|spend|expire|deduct)/.test(typeText)) continue;
    const amt = Number(row.amount);
    if (Number.isFinite(amt) && amt < 0) continue;
    const ms = parseMs(row.created_at, nowMs);
    if (!inWindow(ms, nowMs, DAY_MS)) continue;
    if (row.id) seenCompIds.add(String(row.id));
    compGrantEvents.push({
      ms,
      amount: roundMoney(Math.max(0, Number.isFinite(amt) ? amt : 0)),
      actor: resolveActor(row),
    });
  }
  for (const log of safeAudit) {
    const actionText = `${log.action || ''} ${log.action_category || ''}`.toLowerCase();
    if (!actionText.includes('comp')) continue;
    if (/(redeem|debit|spend|view|list)/.test(actionText)) continue;
    if (log.target_id && seenCompIds.has(String(log.target_id))) continue;
    const ms = parseMs(log.created_at, nowMs);
    if (!inWindow(ms, nowMs, DAY_MS)) continue;
    const amt = Math.abs(extractAmount(log));
    if (amt <= 0 && !/(grant|issue|award|credit)/.test(actionText)) continue;
    compGrantEvents.push({
      ms,
      amount: roundMoney(amt),
      actor: resolveActor(log),
    });
  }

  if (compGrantEvents.length > 0) {
    const sorted = [...compGrantEvents].sort((a, b) => a.ms - b.ms);
    let bestBurstCount = 0;
    let bestBurstTotal = 0;
    let bestBurstLatestMs = 0;
    for (let i = 0; i < sorted.length; i += 1) {
      let j = i;
      let sum = 0;
      while (j < sorted.length && sorted[j].ms - sorted[i].ms <= COMP_BURST_WINDOW_MS) {
        sum += sorted[j].amount;
        j += 1;
      }
      const count = j - i;
      if (count > bestBurstCount || (count === bestBurstCount && sum > bestBurstTotal)) {
        bestBurstCount = count;
        bestBurstTotal = roundMoney(sum);
        bestBurstLatestMs = sorted[j - 1].ms;
      }
    }
    const total24h = roundMoney(sorted.reduce((s, e) => s + e.amount, 0));
    if (bestBurstCount >= COMP_BURST_COUNT_HIGH || total24h >= COMP_BURST_USD_HIGH) {
      const isCritical = bestBurstCount >= COMP_BURST_COUNT_CRITICAL || total24h >= COMP_BURST_USD_CRITICAL;
      const severity = isCritical ? 'critical' : 'high';
      const detail = bestBurstCount >= COMP_BURST_COUNT_HIGH
        ? `${bestBurstCount} Comp Grants In 2 Hr · ${formatUsd(bestBurstTotal || total24h)}`
        : `${sorted.length} Comp Grants Totaling ${formatUsd(total24h)} In 24 Hr`;
      alerts.push({
        id: 'anomaly:comp_burst',
        href: `${ANOMALY_RADAR_ROUTE}&alert=comp_burst`,
        label: 'Unusual Comp Grant Burst Detected',
        detail,
        severity,
        category: 'comp_burst',
        rank: isCritical ? 0 : 1,
        since: bestBurstLatestMs || sorted[sorted.length - 1].ms || nowMs,
        metrics: {
          burst_count_2h: bestBurstCount,
          burst_usd_2h: bestBurstTotal,
          count_24h: sorted.length,
          total_usd_24h: total24h,
        },
      });
    }
  }

  // ── 4. Repeated Failed PIN / Security Lockouts (last 1h / lockout 24h) ──
  const pinFailures1h = [];
  let lockoutTriggered = false;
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

    const ms = parseMs(log.created_at, nowMs);
    if (isLockout && inWindow(ms, nowMs, DAY_MS)) {
      lockoutTriggered = true;
      if (ms > latestAuthMs) latestAuthMs = ms;
    }
    if (inWindow(ms, nowMs, PIN_FAILURE_WINDOW_MS)) {
      pinFailures1h.push({ ms, actor: resolveActor(log), isLockout });
      if (ms > latestAuthMs) latestAuthMs = ms;
    }
  }

  if (pinFailures1h.length >= PIN_FAILURE_COUNT_HIGH || lockoutTriggered) {
    const isCritical = pinFailures1h.length >= PIN_FAILURE_COUNT_CRITICAL || lockoutTriggered;
    const severity = isCritical ? 'critical' : 'high';
    alerts.push({
      id: 'anomaly:pin_lockout',
      href: `${ANOMALY_RADAR_ROUTE}&alert=pin_lockout`,
      label: lockoutTriggered ? 'Security PIN Lockout Triggered' : 'Repeated Failed PIN Attempts',
      detail: lockoutTriggered && pinFailures1h.length < PIN_FAILURE_COUNT_HIGH
        ? 'Staff Terminal Lockout Triggered By Failed PIN Attempts'
        : `${pinFailures1h.length} Failed Auth Attempt${pinFailures1h.length === 1 ? '' : 's'} In Last Hour${lockoutTriggered ? ' · Lockout Active' : ''}`,
      severity,
      category: 'pin_lockout',
      rank: isCritical ? 0 : 1,
      since: latestAuthMs || nowMs,
      metrics: {
        failure_count_1h: pinFailures1h.length,
        lockout_triggered: lockoutTriggered,
      },
    });
  }

  // ── 5. Large Rapid Cash-Outs (single >= $5,000 or >= 2 rapid cash-outs >= $2,500 in 30m) ──
  const cashOuts = [];
  for (const tx of safeCash) {
    if (tx.voided_at) continue;
    const typeText = String(tx.type || '').toLowerCase();
    if (typeText !== 'cash_out' && typeText !== 'payout') continue;
    const amt = Math.abs(extractAmount(tx));
    if (amt <= 0) continue;
    const ms = parseMs(tx.created_at, nowMs);
    if (!inWindow(ms, nowMs, DAY_MS)) continue;
    cashOuts.push({
      ms,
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
      const severity = isCritical ? 'critical' : 'high';
      const detail = hasRapidBurst
        ? `${bestBurst.length} Rapid Cash-Outs Totaling ${formatUsd(bestBurstSum)} In 30 Min`
        : `${formatUsd(maxSingle.amount)} Cash-Out (${maxSingle.player_name})`;
      const sinceMs = hasRapidBurst
        ? bestBurst[bestBurst.length - 1].ms
        : maxSingle.ms;
      alerts.push({
        id: 'anomaly:rapid_cashout',
        href: `${ANOMALY_RADAR_ROUTE}&alert=rapid_cashout`,
        label: 'Large Rapid Cash-Out Activity',
        detail,
        severity,
        category: 'rapid_cashout',
        rank: isCritical ? 0 : 1,
        since: sinceMs || nowMs,
        metrics: {
          burst_count_30m: bestBurst.length,
          burst_total_usd: bestBurstSum,
          max_single_usd: maxSingle.amount,
        },
      });
    }
  }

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
