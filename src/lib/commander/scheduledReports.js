/**
 * Scheduled owner report emails (2026-12-11, round 3 lane owner-reports).
 *
 * In Settings > Notifications a manager picks which reports the room's owners
 * receive (Daily Summary, Revenue, Table Utilization, Waitlist Metrics, Tax
 * Compliance) and when: daily, once the day is closed on Close Day, or weekly,
 * on Monday for the last full Monday-to-Sunday week. The choice is stored in
 * the venue settings JSON the Settings page already saves through
 * (desk_customization.tc_config.scheduled_reports).
 *
 * Delivery uses the weekly owner email's path: the owners' addresses from
 * fetchOwnerEmails and sendCommanderEmail (the World Hub email relay, signed
 * ticket). Weekly emails ride the hub's Monday run of
 * /api/internal/weekly-owner-report (relay ticket); daily emails are sent by
 * the Close Day route when the day is closed. Nothing is sent while Owner
 * Email Reports is switched off. Each room's period is recorded once in
 * commander_system_log, so a repeated run sends nothing twice.
 *
 * Every figure is shown against the previous equal period (the day before,
 * the week before) with the change. A section whose read fails says
 * Unavailable; it never shows zero.
 */
import { businessDateKey, formatDateKey, isDateKey, normalizeRolloverHour, venueTimeZone } from './businessDate';
import { computePeriodMetrics } from './periodMetrics';
import { compareFigure, formatFigure, periodInstants, previousEqualPeriod } from './periodComparison';
import { OWNER_EMAIL_SETTING, fetchOwnerEmails, lastFullWeek } from './weeklyOwnerReport';
import { sendCommanderEmail, emailConfigured } from './emailSender';
import { readWaitlistPages } from './readWaitlistPages';
import { isCompAwardReversal } from './compVoids';
import { readAllPages } from './pagedRead';
import {
  SCHEDULED_REPORTS_SETTING, SCHEDULED_REPORT_ACTION, SCHEDULED_REPORTS, SCHEDULED_REPORT_IDS, SCHEDULED_CADENCES,
  normalizeScheduledReports,
} from './scheduledReportsConfig';

export {
  SCHEDULED_REPORTS_SETTING, SCHEDULED_REPORT_ACTION, SCHEDULED_REPORTS, SCHEDULED_REPORT_IDS, SCHEDULED_CADENCES,
  normalizeScheduledReports,
};

/** The reports to send for `cadence`, or [] when none are chosen, another cadence is, or Owner Email Reports is off. */
export function reportsDue(ext, cadence) {
  const cfg = ext && typeof ext === 'object' ? ext : {};
  if (cfg[OWNER_EMAIL_SETTING] === false) return [];
  const choice = normalizeScheduledReports(cfg[SCHEDULED_REPORTS_SETTING]);
  return choice.cadence === cadence ? choice.reports : [];
}

/**
 * The period a scheduled email covers, as business-day keys, with the
 * previous equal period. Daily: the closed business day and the day before.
 * Weekly: the last full Monday-to-Sunday week before `todayKey` and the week before.
 */
export function scheduledPeriod(cadence, { todayKey, closedKey } = {}) {
  let startKey;
  let endKey;
  if (cadence === 'daily') {
    if (!isDateKey(closedKey)) return null;
    startKey = closedKey;
    endKey = closedKey;
  } else if (cadence === 'weekly') {
    if (!isDateKey(todayKey)) return null;
    const week = lastFullWeek(todayKey);
    startKey = week.start;
    endKey = week.end;
  } else {
    return null;
  }
  const prev = previousEqualPeriod(startKey, endKey);
  return prev ? { cadence, startKey, endKey, prevStartKey: prev.startKey, prevEndKey: prev.endKey, days: prev.days } : null;
}

function money(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round((v + Number.EPSILON) * 100) / 100 : 0;
}

// A paged read as a { data, error } result (r3 sweep 2026-12-11): the
// emailed figures used one .limit(5000) request per source, which PostgREST
// cuts to 1,000 rows, so a week or month of a busy room emailed part of it.
const pagedResult = (buildQuery) => readAllPages(buildQuery)
  .then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error }));

/** Cashier buy-ins, cash-outs and net comps for a window. Voided rows never count. */
async function readCageAndComps(sb, venueId, w) {
  const [cashRes, compRes] = await Promise.all([
    pagedResult(() => sb.from('commander_cash_transactions')
      .select('id, type, amount, voided_at')
      .eq('venue_id', venueId)
      .gte('created_at', w.start)
      .lte('created_at', w.endInclusive)),
    pagedResult(() => sb.from('commander_member_comp_log')
      .select('id, type, amount')
      .eq('venue_id', venueId)
      .gte('created_at', w.start)
      .lte('created_at', w.endInclusive)),
  ]);
  if (cashRes.error) throw cashRes.error;
  if (compRes.error) throw compRes.error;
  let buyIns = 0;
  let cashOuts = 0;
  for (const t of cashRes.data || []) {
    if (!t || t.voided_at || t.type === 'void' || t.type === 'refund') continue;
    const amt = Number(t.amount) || 0;
    if (t.type === 'buy_in' || t.type === 'add_on') buyIns += amt;
    else if (t.type === 'cash_out') cashOuts += amt;
  }
  const comps = compRes.data || [];
  const issued = comps.filter((c) => c && (c.type === 'award' || c.type === 'auto_hourly' || !c.type))
    .reduce((s, c) => s + Math.abs(Number(c.amount) || 0), 0);
  const voided = comps.filter((c) => c && isCompAwardReversal(c)).reduce((s, c) => s + Math.abs(Number(c.amount) || 0), 0);
  return { buy_ins: money(buyIns), cash_outs: money(cashOuts), comps_net: money(Math.max(0, issued - voided)) };
}

/**
 * Waitlist figures for signups made in the window, by the rules of the
 * Waitlist Metrics report (pages/api/reports/waitlist-metrics.js): each
 * signup counts once by its current outcome; rates use resolved signups.
 */
export function summarizeWaitlist(rows) {
  const all = Array.isArray(rows) ? rows : [];
  const seated = all.filter((e) => e.status === 'seated').length;
  const noShows = all.filter((e) => e.status === 'no_show' || e.status === 'passed').length;
  const removed = all.filter((e) => e.status === 'removed' || e.status === 'cancelled').length;
  const resolved = seated + noShows + removed;
  const waits = [];
  for (const e of all) {
    const target = e.seated_at || e.last_called_at;
    if (!target || !e.created_at) continue;
    const mins = (new Date(target).getTime() - new Date(e.created_at).getTime()) / 60000;
    if (Number.isFinite(mins) && mins >= 0) waits.push(mins);
  }
  return {
    signups: all.length,
    seated,
    walk_aways: noShows + removed,
    call_to_seat_rate: resolved > 0 ? Math.round((seated / resolved) * 100) : 0,
    average_wait_minutes: waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : 0,
  };
}

async function readWaitlist(sb, venueId, w) {
  const { data, error } = await readWaitlistPages(() => sb
    .from('commander_waitlist')
    .select('id, status, created_at, last_called_at, seated_at')
    .eq('venue_id', venueId)
    .gte('created_at', w.start)
    .lt('created_at', w.end), 500);
  if (error) throw error;
  return summarizeWaitlist(data);
}

/** Reportable wins (W-2G) whose event date falls in the period, as the Tax Compliance report reads them. */
export function summarizeTaxEvents(rows) {
  const all = Array.isArray(rows) ? rows : [];
  return {
    reportable_wins: all.length,
    reportable_gross: money(all.reduce((s, e) => s + (Number(e.gross_amount) || 0), 0)),
    withholding: money(all.reduce((s, e) => s + (Number(e.withholding_amount) || 0), 0)),
    forms_generated: all.filter((e) => e.w2g_generated).length,
    forms_pending: all.filter((e) => !e.w2g_generated).length,
  };
}

async function readTax(sb, venueId, startKey, endKey) {
  const { data, error } = await pagedResult(() => sb
    .from('commander_tax_events')
    .select('id, gross_amount, withholding_amount, w2g_generated')
    .eq('venue_id', venueId)
    .gte('event_date', startKey)
    .lte('event_date', endKey));
  if (error) throw error;
  return summarizeTaxEvents(data);
}

/**
 * The sections for the chosen reports. Each read that fails leaves its
 * figures null, which the email prints as Unavailable.
 */
export async function readScheduledSections(sb, venueId, reports, period, timeZone, rolloverHour = 0) {
  const cur = periodInstants(period.startKey, period.endKey, timeZone, rolloverHour);
  const prev = periodInstants(period.prevStartKey, period.prevEndKey, timeZone, rolloverHour);
  const want = new Set(reports);
  const settle = async (fn) => {
    try { return await fn(); } catch (err) {
      console.warn('[scheduled-reports] read failed:', err?.message || err);
      return null;
    }
  };
  const both = async (fn) => {
    const [c, p] = await Promise.all([settle(() => fn(cur, period.startKey, period.endKey)), settle(() => fn(prev, period.prevStartKey, period.prevEndKey))]);
    return c && p ? { c, p } : { c: null, p: null };
  };
  const needMetrics = want.has('daily_summary') || want.has('revenue') || want.has('table_utilization');
  const readRewards = async (w) => {
    const [econRes, ptsRes] = await Promise.all([
      sb.rpc('commander_membership_economics', { p_venue: Number(venueId), p_from: w.start, p_to: w.endInclusive }),
      sb.rpc('commander_reward_points_outstanding', { p_venue: Number(venueId) }),
    ]);
    if (econRes.error) throw econRes.error;
    const plans = Array.isArray(econRes.data?.plans) ? econRes.data.plans : [];
    const sum = (k) => plans.reduce((s, p) => s + (Number(p?.[k]) || 0), 0);
    return {
      active_members: sum('active_members'),
      monthly_recurring: money(sum('monthly_recurring')),
      sales_paid: money(sum('sales_paid')),
      lapses: Number(econRes.data?.lapses || 0),
      points_outstanding: Number(ptsRes.data?.outstanding || 0),
    };
  };
  const [m, cage, wl, tax, rw] = await Promise.all([
    needMetrics ? both((w) => computePeriodMetrics(sb, venueId, w.start, w.endInclusive)) : null,
    want.has('daily_summary') ? both((w) => readCageAndComps(sb, venueId, w)) : null,
    want.has('waitlist_metrics') ? both((w) => readWaitlist(sb, venueId, w)) : null,
    want.has('tax_compliance') ? both((_w, s, e) => readTax(sb, venueId, s, e)) : null,
    want.has('rewards_memberships') ? both((w) => readRewards(w)) : null,
  ]);
  const f = (label, kind, src, pick) => ({ label, kind, current: src?.c ? pick(src.c) : null, previous: src?.p ? pick(src.p) : null });
  const rb = (k) => (x) => x.revenue_breakdown?.[k];
  const builders = {
    daily_summary: () => [
      f('Total Players', 'count', m, (x) => x.total_players),
      f('Table-Open Hours', 'hours', m, (x) => x.table_hours),
      f('Tournaments Run', 'count', m, (x) => x.tournaments_run),
      f('House Revenue', 'money', m, (x) => x.revenue),
      f('Buy-Ins And Add-Ons', 'money', cage, (x) => x.buy_ins),
      f('Cash-Outs', 'money', cage, (x) => x.cash_outs),
      f('Comps Issued (Net)', 'money', cage, (x) => x.comps_net),
    ],
    revenue: () => [
      f('House Revenue', 'money', m, (x) => x.revenue),
      f('Time Sales', 'money', m, rb('time_revenue')),
      f('Membership Sales', 'money', m, rb('membership_revenue')),
      f('Tournament House Fees', 'money', m, rb('tournament_fees')),
      f('Tournament Prize Pools (Player Funds)', 'money', m, rb('tournament_prize_pools')),
    ],
    table_utilization: () => [
      f('Table-Open Hours', 'hours', m, (x) => x.table_hours),
      f('Seat Hours', 'hours', m, (x) => x.seat_hours),
      f('Average Seats Filled Per Open Table', 'decimal', m, (x) => (Number(x.table_hours) > 0 ? Number(x.seat_hours) / Number(x.table_hours) : 0)),
      f('Cash Game Players', 'count', m, (x) => x.cash_players),
    ],
    waitlist_metrics: () => [
      f('Waitlist Signups', 'count', wl, (x) => x.signups),
      f('Seated', 'count', wl, (x) => x.seated),
      f('Call-To-Seat Rate', 'percent', wl, (x) => x.call_to_seat_rate),
      f('Average Wait', 'minutes', wl, (x) => x.average_wait_minutes),
      f('Walk-Aways', 'count', wl, (x) => x.walk_aways),
    ],
    tax_compliance: () => [
      f('Reportable Wins (W-2G)', 'count', tax, (x) => x.reportable_wins),
      f('Reportable Gross', 'money', tax, (x) => x.reportable_gross),
      f('Withholding', 'money', tax, (x) => x.withholding),
      f('W-2G Forms Generated', 'count', tax, (x) => x.forms_generated),
      f('W-2G Forms Still To Generate', 'count', tax, (x) => x.forms_pending),
    ],
    rewards_memberships: () => [
      f('Active Paid Members', 'count', rw, (x) => x.active_members),
      f('Monthly Recurring Revenue', 'money', rw, (x) => x.monthly_recurring),
      f('Membership Sales Collected', 'money', rw, (x) => x.sales_paid),
      f('Membership Lapses', 'count', rw, (x) => x.lapses),
      f('Outstanding Reward Points', 'count', rw, (x) => x.points_outstanding),
    ],
  };
  return SCHEDULED_REPORTS.filter((r) => want.has(r.id)).map((r) => {
    const figures = builders[r.id]();
    return { id: r.id, title: r.label, figures, unavailable: figures.every((x) => x.current === null) };
  });
}

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function periodText(startKey, endKey) {
  if (startKey === endKey) return formatDateKey(startKey);
  return `${formatDateKey(startKey, { month: 'short', day: 'numeric' })} - ${formatDateKey(endKey)}`;
}

/** Subject, HTML and text for one room's scheduled reports. */
export function buildScheduledReportEmail({ venueName, period, sections }) {
  const name = String(venueName || 'Your Poker Room').slice(0, 80);
  const daily = period.cadence === 'daily';
  const nowLabel = daily ? 'This Day' : 'This Week';
  const prevLabel = daily ? 'Day Before' : 'Week Before';
  const range = periodText(period.startKey, period.endKey);
  const prevRange = periodText(period.prevStartKey, period.prevEndKey);
  const subject = `${name}: ${daily ? 'Daily' : 'Weekly'} Reports (${range})`;
  const td = 'padding:9px 12px;border-bottom:1px solid #E5E7EB;font-size:14px;color:#1F2937';
  const th = 'padding:8px 12px;border-bottom:1px solid #E5E7EB;font-size:12px;color:#6B7280;text-align:right;font-weight:600';
  const rowsOf = (s) => s.figures.map((x) => [x.label, formatFigure(x.current, x.kind), formatFigure(x.previous, x.kind), compareFigure(x.current, x.previous, x.kind).text]);
  const htmlSections = sections.map((s) => `
  <div style="padding:18px 24px 6px;font-size:13px;color:#F2F7FF;font-weight:700;letter-spacing:.04em">${esc(s.title.toUpperCase())}</div>
  ${s.unavailable ? `<div style="padding:0 24px 8px;font-size:14px;color:#B91C1C">Unavailable: This Report Could Not Be Read. Open It In Club Commander.</div>` : ''}
  <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse">
    <tr><td style="${th};text-align:left"></td><td style="${th}">${nowLabel}</td><td style="${th}">${prevLabel}</td><td style="${th}">Change</td></tr>
    ${rowsOf(s).map(([k, v, p, c]) => `<tr><td style="${td}">${esc(k)}</td><td style="${td};font-weight:700;text-align:right">${esc(v)}</td><td style="${td};color:#6B7280;text-align:right">${esc(p)}</td><td style="${td};color:#6B7280;font-size:13px;text-align:right">${esc(c)}</td></tr>`).join('')}
  </table>`).join('');
  const html = `
<div style="font-family:Inter,-apple-system,Segoe UI,sans-serif;max-width:640px;margin:0 auto;background:#FFFFFF">
  <div style="background:#1054AE;padding:20px 24px">
    <div style="color:#FFFFFF;font-size:13px;letter-spacing:.04em">CLUB COMMANDER</div>
    <div style="color:#FFFFFF;font-size:22px;font-weight:700;margin-top:4px">${esc(name)}</div>
    <div style="color:#1054AE;font-size:14px;margin-top:2px">${daily ? 'Day' : 'Week'} Of ${esc(range)}, Compared With ${esc(prevRange)}</div>
  </div>
  ${htmlSections}
  <div style="padding:20px 24px">
    <a href="https://commander.smarter.poker/commander/reports" style="display:inline-block;background:#1054AE;color:#FFFFFF;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:600;font-size:15px">Open Full Reports</a>
  </div>
  <div style="padding:0 24px 24px;font-size:12px;color:#9CA3AF;line-height:1.5">
    House revenue is time charges, memberships and tournament fees. Chips bought and prize pools are player money and are not counted as revenue.<br/>
    ${daily ? 'Sent when the day is closed.' : 'Sent every Monday for the week before.'} A manager chooses these reports in Settings, under Notifications, and can turn them off with the Owner Email Reports switch.
  </div>
</div>`.trim();
  const text = [
    `${name} - ${daily ? 'Day' : 'Week'} Of ${range}, Compared With ${prevRange}`,
    ...sections.flatMap((s) => [
      '',
      s.title,
      ...(s.unavailable ? ['Unavailable: This Report Could Not Be Read.'] : []),
      ...rowsOf(s).map(([k, v, p, c]) => `${k}: ${v} (${prevLabel}: ${p}; ${c})`),
    ]),
    '',
    'Full reports: https://commander.smarter.poker/commander/reports',
    'A manager can change or turn off these reports in Settings, under Notifications.',
  ].join('\n');
  return { subject, html, text };
}

/**
 * Send (or, dry, describe) one room's scheduled reports for `cadence`.
 * `closedKey` is the business day just closed (daily). `resend` sends a
 * recorded period again (a manager's Send Now). Never throws.
 * Returns { venue_id, cadence, sent, skipped, period_start?, recipients?, error? }.
 * @param {any} sb
 * @param {number} venueId
 * @param {Record<string, any>} [opts]
 */
export async function runScheduledReports(sb, venueId, { cadence, closedKey, resend = false, dry = false, now = new Date(), venue: knownVenue, settings: knownSettings, sendImpl = sendCommanderEmail } = {}) {
  const row = { venue_id: venueId, cadence, sent: 0, skipped: null };
  try {
    if (!dry && !emailConfigured()) { row.skipped = 'email_not_configured'; return row; }
    let settings = knownSettings;
    if (settings === undefined) {
      const { data, error } = await sb.from('commander_venue_settings').select('desk_customization').eq('venue_id', venueId).maybeSingle();
      if (error) throw error;
      settings = data;
    }
    const ext = settings?.desk_customization?.tc_config || {};
    if (ext[OWNER_EMAIL_SETTING] === false) { row.skipped = 'switched_off'; return row; }
    const reports = reportsDue(ext, cadence);
    if (!reports.length) { row.skipped = 'not_scheduled'; return row; }

    let venue = knownVenue;
    if (!venue) {
      const { data, error } = await sb.from('poker_venues').select('id, name, state, timezone').eq('id', venueId).maybeSingle();
      if (error) throw error;
      venue = data || { id: venueId };
    }
    const timeZone = venueTimeZone(venue);
    const rolloverHour = normalizeRolloverHour(ext.business_day_rollover_hour ?? 0);
    const period = scheduledPeriod(cadence, { todayKey: businessDateKey(now, timeZone, rolloverHour), closedKey });
    if (!period) { row.skipped = 'no_period'; return row; }
    row.period_start = period.startKey;

    if (!dry && !resend) {
      const { data: already, error } = await sb
        .from('commander_system_log')
        .select('id')
        .eq('venue_id', venueId)
        .eq('action', SCHEDULED_REPORT_ACTION)
        .contains('details', { cadence, period_start: period.startKey })
        .limit(1);
      if (error) throw error;
      if (already && already.length) { row.skipped = 'already_sent'; return row; }
    }

    const recipients = await fetchOwnerEmails(sb, venueId, ext.owner_report_emails);
    row.recipients = recipients.length;
    if (!recipients.length) { row.skipped = 'no_owner_email'; return row; }

    const sections = await readScheduledSections(sb, venueId, reports, period, timeZone, rolloverHour);
    const email = buildScheduledReportEmail({ venueName: venue.name, period, sections });
    if (dry) { row.skipped = 'dry_run'; row.subject = email.subject; row.reports = reports; return row; }

    const results = await Promise.all(recipients.map((to) => sendImpl({ to, subject: email.subject, html: email.html, text: email.text })));
    row.sent = results.filter((r) => r?.ok).length;
    if (row.sent > 0) {
      const { error: logErr } = await sb.from('commander_system_log').insert({
        venue_id: venueId,
        action: SCHEDULED_REPORT_ACTION,
        details: { cadence, period_start: period.startKey, period_end: period.endKey, reports, sent: row.sent },
        performed_by_name: 'scheduled owner reports',
      });
      if (logErr) console.warn('[scheduled-reports] log insert failed:', logErr.message);
    } else {
      row.skipped = 'send_failed';
      row.error = String(results.find((r) => r?.error)?.error || 'unknown').slice(0, 200);
    }
  } catch (err) {
    row.skipped = 'error';
    row.error = String(err?.message || err).slice(0, 200);
  }
  return row;
}

/** The most recent closed business day for a room, or null. */
export async function latestClosedDay(sb, venueId) {
  const { data, error } = await sb
    .from('commander_day_closes')
    .select('close_date')
    .eq('venue_id', venueId)
    .order('close_date', { ascending: false })
    .limit(1);
  if (error) throw error;
  const key = data && data[0] ? String(data[0].close_date).slice(0, 10) : null;
  return isDateKey(key) ? key : null;
}

/**
 * Close Day's hook: send the room's DAILY scheduled reports for the business
 * day just closed. The close never waits more than `budgetMs` for the email
 * relay and never fails because of it; an amended close sends nothing twice
 * (the day is recorded once). Returns the run row, or { skipped: 'still_sending' }.
 */
export async function sendDailyReportsAfterClose(sb, venueId, closedKey, { budgetMs = 8000, ...opts } = {}) {
  if (!emailConfigured()) return { venue_id: venueId, cadence: 'daily', sent: 0, skipped: 'email_not_configured' };
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ venue_id: venueId, cadence: 'daily', sent: 0, skipped: 'still_sending' }), budgetMs);
  });
  try {
    return await Promise.race([runScheduledReports(sb, venueId, { cadence: 'daily', closedKey, ...opts }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
