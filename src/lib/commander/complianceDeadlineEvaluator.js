/**
 * Proactive Regulatory & Tax Deadline Evaluator (P7-04)
 *
 * Evaluates unfiled FinCEN Title 31 CTR filings against the statutory 15-day
 * filing window with progressive escalation tiers:
 *   - Day 10-11: warning_day_10
 *   - Day 12-13: urgent_day_12
 *   - Day 14:    critical_day_14
 *   - Day 15+:   overdue
 *
 * Also evaluates annual IRS W-2G (January 31) and IRS Form 8027 (February 28)
 * calendar deadlines when within 21 calendar days.
 */

const MS_PER_DAY = 86_400_000;
const CTR_STATUTORY_DAYS = 15;
const TAX_CALENDAR_WINDOW_DAYS = 21;

/** @param {unknown} input */
function toUtcMidnightMs(input) {
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return null;
    return Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate());
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const dateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (dateOnly) {
      return Date.UTC(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate());
    }
  }
  return null;
}

/** @param {number} ms */
function formatUtcDate(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Evaluate unfiled FinCEN CTR deadlines and upcoming annual IRS tax calendar deadlines.
 *
 * @param {object} [params]
 * @param {Array<any>} [params.ctrFilings]
 * @param {Date | string} [params.now]
 */
export function evaluateComplianceDeadlines({ ctrFilings = [], now = new Date() } = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMidnightMs = /** @type {number} */ (toUtcMidnightMs(nowDate) ?? toUtcMidnightMs(new Date()) ?? Date.now());
  const safeFilings = Array.isArray(ctrFilings) ? ctrFilings : [];

  /** @type {Array<any>} */
  const ctrAlerts = [];
  const seenKeys = new Set();

  for (const filing of safeFilings) {
    if (!filing || typeof filing !== 'object') continue;
    // Already filed CTRs are never flagged
    if (filing.filed_at || (typeof filing.bsa_id === 'string' && filing.bsa_id.trim().length > 0)) {
      continue;
    }

    const businessMidnightMs = toUtcMidnightMs(filing.business_date);
    const dueMidnightMs = toUtcMidnightMs(filing.due_date)
      ?? (businessMidnightMs !== null ? businessMidnightMs + CTR_STATUTORY_DAYS * MS_PER_DAY : null);

    if (dueMidnightMs === null) continue;

    const daysElapsed = businessMidnightMs !== null
      ? Math.floor((nowMidnightMs - businessMidnightMs) / MS_PER_DAY)
      : CTR_STATUTORY_DAYS - Math.ceil((dueMidnightMs - nowMidnightMs) / MS_PER_DAY);

    const daysRemaining = Math.ceil((dueMidnightMs - nowMidnightMs) / MS_PER_DAY);

    let tier = null;
    let severity = null;
    if (daysElapsed >= 15 || daysRemaining <= 0) {
      tier = 'overdue';
      severity = 'overdue';
    } else if (daysElapsed >= 14) {
      tier = 'critical_day_14';
      severity = 'critical';
    } else if (daysElapsed >= 12) {
      tier = 'urgent_day_12';
      severity = 'urgent';
    } else if (daysElapsed >= 10) {
      tier = 'warning_day_10';
      severity = 'warning';
    }

    if (!tier) continue;

    const filingId = String(filing.id || filing.player_key || `${filing.venue_id || 'v'}-${filing.business_date || 'd'}`);
    const dedupeKey = `ctr:${filing.venue_id ?? 'global'}:${filingId}:${tier}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    ctrAlerts.push({
      kind: 'fincen_ctr',
      tier,
      severity,
      dedupe_key: dedupeKey,
      filing_id: filing.id || null,
      venue_id: filing.venue_id ?? null,
      business_date: businessMidnightMs !== null ? formatUtcDate(businessMidnightMs) : null,
      due_date: formatUtcDate(dueMidnightMs),
      days_elapsed: daysElapsed,
      days_remaining: daysRemaining,
      total_cash_in: Number(filing.total_cash_in || 0),
      total_cash_out: Number(filing.total_cash_out || 0),
      message:
        tier === 'overdue'
          ? `FinCEN CTR Overdue By ${Math.abs(daysRemaining)} Day(s) (Due ${formatUtcDate(dueMidnightMs)})`
          : `FinCEN CTR Escalation (${tier}) · ${daysRemaining} Day(s) Remaining Until ${formatUtcDate(dueMidnightMs)}`,
    });
  }

  // Annual IRS Tax Calendar Deadlines: W-2G (Jan 31) and Form 8027 (Feb 28) within 21 days
  /** @type {Array<any>} */
  const taxCalendarAlerts = [];
  const currentYear = new Date(nowMidnightMs).getUTCFullYear();
  const candidateYears = [currentYear, currentYear + 1];

  const annualDeadlines = [
    { code: 'w2g_annual', form: 'IRS Form W-2G', month: 0, day: 31 },
    { code: 'form_8027_annual', form: 'IRS Form 8027', month: 1, day: 28 },
  ];

  for (const year of candidateYears) {
    for (const item of annualDeadlines) {
      const deadlineMs = Date.UTC(year, item.month, item.day);
      const daysUntil = Math.ceil((deadlineMs - nowMidnightMs) / MS_PER_DAY);
      if (daysUntil >= 0 && daysUntil <= TAX_CALENDAR_WINDOW_DAYS) {
        const dedupeKey = `tax_calendar:${item.code}:${year}`;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);

        const severity = daysUntil <= 3 ? 'critical' : daysUntil <= 7 ? 'urgent' : 'warning';
        taxCalendarAlerts.push({
          kind: 'tax_calendar',
          code: item.code,
          form: item.form,
          tier: item.code,
          severity,
          dedupe_key: dedupeKey,
          due_date: formatUtcDate(deadlineMs),
          days_remaining: daysUntil,
          message: `${item.form} Annual Filing Deadline In ${daysUntil} Day(s) (${formatUtcDate(deadlineMs)})`,
        });
      }
    }
  }

  const allAlerts = [...ctrAlerts, ...taxCalendarAlerts];

  return {
    evaluated_at: new Date(nowMidnightMs).toISOString(),
    ctr_alerts: ctrAlerts,
    tax_calendar_alerts: taxCalendarAlerts,
    alerts: allAlerts,
    summary: {
      total_alerts: allAlerts.length,
      overdue_count: ctrAlerts.filter((a) => a.tier === 'overdue').length,
      critical_count: ctrAlerts.filter((a) => a.tier === 'critical_day_14').length,
      urgent_count: ctrAlerts.filter((a) => a.tier === 'urgent_day_12').length,
      warning_count: ctrAlerts.filter((a) => a.tier === 'warning_day_10').length,
      tax_calendar_count: taxCalendarAlerts.length,
    },
  };
}
