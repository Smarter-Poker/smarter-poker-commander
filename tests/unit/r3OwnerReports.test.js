/**
 * Round 3 lane owner-reports (2026-12-11): period comparisons in the Reports
 * Hub packet and the weekly owner email, and scheduled report emails.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import {
  REPORT_WINDOW_DAYS, presetPeriodKeys, previousEqualPeriod, periodInstants, businessDaysInPeriod,
  compareFigure, formatFigure, comparisonRows, headlineFigures,
} from '../../src/lib/commander/periodComparison';
import { getDateRange, getPeriodKeys, getPreviousDateRange } from '../../pages/api/reports/summary';
import {
  normalizeScheduledReports, reportsDue, scheduledPeriod, summarizeWaitlist, summarizeTaxEvents,
  buildScheduledReportEmail, readScheduledSections, runScheduledReports, sendDailyReportsAfterClose,
  SCHEDULED_REPORT_ACTION,
} from '../../src/lib/commander/scheduledReports';

const read = (p) => fs.readFileSync(p, 'utf8');
const TZ = 'America/Chicago';
const NOW = new Date('2026-12-11T21:00:00Z'); // 3 PM Friday in Chicago

describe('the previous equal period is the same number of business days just before', () => {
  it('presets are 1, 7, 30 and 90 business days, today included', () => {
    expect(REPORT_WINDOW_DAYS).toEqual({ today: 1, week: 7, month: 30, quarter: 90 });
    expect(presetPeriodKeys('week', '2026-12-11')).toEqual({ startKey: '2026-12-05', endKey: '2026-12-11', days: 7 });
    expect(presetPeriodKeys('month', '2026-12-11').startKey).toBe('2026-11-12');
    expect(presetPeriodKeys('quarter', '2026-12-11').startKey).toBe('2026-09-13');
    expect(presetPeriodKeys('fortnight', '2026-12-11')).toBeNull();
  });

  it('the 7 business days before the last 7, the day before one day, a custom span of 3 before it', () => {
    expect(previousEqualPeriod('2026-12-05', '2026-12-11')).toEqual({ startKey: '2026-11-28', endKey: '2026-12-04', days: 7 });
    expect(previousEqualPeriod('2026-12-11', '2026-12-11')).toEqual({ startKey: '2026-12-10', endKey: '2026-12-10', days: 1 });
    expect(previousEqualPeriod('2026-03-01', '2026-03-03')).toEqual({ startKey: '2026-02-26', endKey: '2026-02-28', days: 3 });
    expect(previousEqualPeriod('2026-12-11', '2026-12-01')).toBeNull();
    expect(businessDaysInPeriod('2026-12-05', '2026-12-11')).toBe(7);
  });

  it('instants honour DST and the rollover hour (25-hour day on 2026-11-01)', () => {
    const w = periodInstants('2026-11-01', '2026-11-01', TZ, 0);
    expect(w.start).toBe('2026-11-01T05:00:00.000Z');
    expect(w.end).toBe('2026-11-02T06:00:00.000Z');
    expect(w.endInclusive).toBe('2026-11-02T05:59:59.999Z');
    // With a 4 AM rollover the day starts after the clocks went back.
    expect(periodInstants('2026-11-01', '2026-11-01', TZ, 4).start).toBe('2026-11-01T10:00:00.000Z');
  });

  it('the summary route compares 7 business days with the 7 before, not a millisecond shift', () => {
    expect(getDateRange('week', TZ, '', '', '', 0, NOW)).toEqual({ start: '2026-12-05T06:00:00.000Z', end: '2026-12-12T05:59:59.999Z' });
    const keys = getPeriodKeys('week', TZ, '', '', '', 0, NOW);
    expect(getPreviousDateRange(keys, TZ, 0)).toEqual({
      start: '2026-11-28T06:00:00.000Z', end: '2026-12-05T05:59:59.999Z', start_key: '2026-11-28', end_key: '2026-12-04', days: 7,
    });
    // A custom range across the DST change keeps whole business days on both sides.
    const custom = getPeriodKeys('custom', TZ, '', '2026-11-02', '2026-11-03', 4, NOW);
    expect(getPreviousDateRange(custom, TZ, 4)).toMatchObject({ start: '2026-10-31T09:00:00.000Z', end: '2026-11-02T09:59:59.999Z', days: 2 });
    expect(getPeriodKeys('custom', TZ, '', '2026-12-10', '2026-12-01', 0, NOW)).toBeNull();
    expect(getPreviousDateRange(null, TZ, 0)).toBeNull();
  });
});

describe('a figure against the previous period', () => {
  it('reads the change plainly, with the percentage only when there was something before', () => {
    expect(compareFigure(1250.5, 1000, 'money').text).toBe('Up $250.50 (+25%)');
    expect(compareFigure(3, 6, 'count').text).toBe('Down 3 (-50%)');
    expect(compareFigure(4, 0, 'count')).toMatchObject({ text: 'Up 4 (None Before)', change_pct: null });
    expect(compareFigure(0, 0, 'count').text).toBe('No Change');
    expect(compareFigure(80, 80, 'count').text).toBe('No Change');
    expect(compareFigure(12.5, 10, 'hours').text).toBe('Up 2.5h (+25%)');
    expect(compareFigure(60, 75, 'percent').text).toBe('Down 15 Pts');
    expect(compareFigure(null, 5, 'count').text).toBe('Unavailable');
  });

  it('a figure that could not be read says Unavailable, never zero', () => {
    expect(formatFigure(null, 'money')).toBe('Unavailable');
    expect(formatFigure(undefined, 'count')).toBe('Unavailable');
    expect(formatFigure(0, 'money')).toBe('$0.00');
  });

  it('the Reports Hub packet compares every headline figure', () => {
    const rows = comparisonRows(headlineFigures(
      { total_players: 90, cash_players: 60, tournament_entries: 40, table_hours: 50, seat_hours: 300, tournaments_run: 2, revenue: 2100,
        revenue_breakdown: { time_revenue: 1500, membership_revenue: 300, tournament_fees: 300, tournament_prize_pools: 4000 } },
      { total_players: 70, cash_players: 60, tournament_entries: 20, table_hours: 40, seat_hours: 250, tournaments_run: 1, revenue: 1800,
        revenue_breakdown: { time_revenue: 1200, membership_revenue: 300, tournament_fees: 300, tournament_prize_pools: 2000 } },
    ));
    expect(rows.map((r) => r[0])).toEqual([
      'Total Players', 'Cash Game Players', 'Tournament Entries', 'Table-Open Hours', 'Seat Hours', 'Tournaments Run',
      'House Revenue', 'Time Sales', 'Membership Sales', 'Tournament House Fees', 'Tournament Prize Pools (Player Funds)',
    ]);
    expect(rows[0]).toEqual(['Total Players', '90', '70', 'Up 20 (+29%)']);
    expect(rows[6]).toEqual(['House Revenue', '$2,100.00', '$1,800.00', 'Up $300.00 (+17%)']);
    expect(rows[1][3]).toBe('No Change');
  });

  it('the hub boxes carry no comparison; the CSV and Print do', () => {
    const src = read('pages/commander/reports/index.js');
    expect(src).toContain('comparisonRows(headlineFigures(summary, prev))');
    const boxes = src.slice(src.indexOf('{/* Quick Stats */}'), src.indexOf('{/* Core Financial'));
    expect(boxes).not.toMatch(/prev|delta|%/i);
    expect(src).not.toContain('deltas.');
  });
});

describe('the scheduled report choice', () => {
  it('stores only known reports, once each, and a known cadence', () => {
    expect(normalizeScheduledReports({ reports: ['revenue', 'bogus', 'revenue', 'daily_summary'], cadence: 'hourly' }))
      .toEqual({ reports: ['daily_summary', 'revenue'], cadence: 'weekly' });
    expect(normalizeScheduledReports(null)).toEqual({ reports: [], cadence: 'weekly' });
    expect(normalizeScheduledReports({ reports: ['tax_compliance'], cadence: 'daily' })).toEqual({ reports: ['tax_compliance'], cadence: 'daily' });
  });

  it('nothing is due while Owner Email Reports is off or for the other cadence', () => {
    const ext = { scheduled_reports: { reports: ['revenue'], cadence: 'daily' } };
    expect(reportsDue(ext, 'daily')).toEqual(['revenue']);
    expect(reportsDue(ext, 'weekly')).toEqual([]);
    expect(reportsDue({ ...ext, owner_email_reports_enabled: false }, 'daily')).toEqual([]);
  });

  it('daily covers the closed day against the day before; weekly the last full week against the week before', () => {
    expect(scheduledPeriod('daily', { closedKey: '2026-12-10' })).toMatchObject({ startKey: '2026-12-10', endKey: '2026-12-10', prevStartKey: '2026-12-09', prevEndKey: '2026-12-09' });
    expect(scheduledPeriod('weekly', { todayKey: '2026-12-14' })).toMatchObject({ startKey: '2026-12-07', endKey: '2026-12-13', prevStartKey: '2026-11-30', prevEndKey: '2026-12-06', days: 7 });
    expect(scheduledPeriod('daily', {})).toBeNull();
  });

  it('the settings route stores the choice cleaned and only managers read it', () => {
    const src = read('pages/api/settings.js');
    expect(src).toMatch(/if \(extKey === 'scheduled_reports'\) \{\s*\/\/[^\n]*\n\s*nextTcConfig\[extKey\] = normalizeScheduledReports\(updates\[extKey\]\);/);
    expect(src.slice(src.indexOf('export const MANAGER_ONLY_SETTINGS_KEYS'), src.indexOf('/** The settings a role may read'))).toContain("'scheduled_reports'");
  });
});

describe('scheduled report figures', () => {
  it('waitlist and tax figures follow their reports', () => {
    expect(summarizeWaitlist([
      { status: 'seated', created_at: '2026-12-10T20:00:00Z', seated_at: '2026-12-10T20:30:00Z' },
      { status: 'seated', created_at: '2026-12-10T20:00:00Z', seated_at: '2026-12-10T20:10:00Z' },
      { status: 'removed', created_at: '2026-12-10T20:00:00Z' },
      { status: 'waiting', created_at: '2026-12-10T21:00:00Z' },
    ])).toEqual({ signups: 4, seated: 2, walk_aways: 1, call_to_seat_rate: 67, average_wait_minutes: 20 });
    expect(summarizeTaxEvents([
      { gross_amount: 6000, withholding_amount: 0, w2g_generated: true },
      { gross_amount: 12000.5, withholding_amount: 2880, w2g_generated: false },
    ])).toEqual({ reportable_wins: 2, reportable_gross: 18000.5, withholding: 2880, forms_generated: 1, forms_pending: 1 });
  });

  it('the email escapes the room name and prints Unavailable for a failed read', () => {
    const out = buildScheduledReportEmail({
      venueName: 'Aces <b>Room</b>',
      period: scheduledPeriod('daily', { closedKey: '2026-12-10' }),
      sections: [
        { id: 'revenue', title: 'Revenue', unavailable: false, figures: [{ label: 'House Revenue', kind: 'money', current: 500, previous: 400 }] },
        { id: 'tax_compliance', title: 'Tax Compliance Summary', unavailable: true, figures: [{ label: 'Reportable Wins (W-2G)', kind: 'count', current: null, previous: null }] },
      ],
    });
    expect(out.subject).toBe('Aces <b>Room</b>: Daily Reports (Dec 10, 2026)');
    expect(out.html).not.toContain('<b>Room</b>');
    expect(out.text).toContain('House Revenue: $500.00 (Day Before: $400.00; Up $100.00 (+25%))');
    expect(out.text).toContain('Reportable Wins (W-2G): Unavailable (Day Before: Unavailable; Unavailable)');
    expect(out.html).toContain('Unavailable: This Report Could Not Be Read');
  });
});

// A chainable fake of the Supabase client: every query resolves through `answer`.
function fakeSb(answer) {
  const inserts = [];
  const sb = {
    inserts,
    auth: { admin: { getUserById: async () => ({ data: { user: { email: null } } }) } },
    from(table) {
      const q = { table, ops: [] };
      const b = new Proxy({}, {
        get(_t, prop) {
          if (prop === 'then') return (res, rej) => Promise.resolve(answer(q)).then(res, rej);
          if (prop === 'maybeSingle') return () => Promise.resolve(answer({ ...q, single: true }));
          if (prop === 'insert') return (row) => { inserts.push({ table, row }); return Promise.resolve({ error: null }); };
          return (...args) => { q.ops.push([prop, ...args]); return b; };
        },
      });
      return b;
    },
  };
  return sb;
}

function roomAnswer({ settings, logged = [], failTax = false } = {}) {
  return (q) => {
    switch (q.table) {
      case 'commander_venue_settings': return { data: settings, error: null };
      case 'poker_venues': return { data: { id: 7, name: 'Aces', timezone: TZ }, error: null };
      case 'commander_system_log': return { data: logged, error: null };
      case 'commander_staff': return { data: [{ id: 's1', email: 'owner@aces.com' }], error: null };
      case 'commander_tax_events': return failTax ? { data: null, error: { message: 'boom' } } : { data: [{ gross_amount: 6000, withholding_amount: 0, w2g_generated: false }], error: null };
      case 'commander_cash_transactions': return { data: [{ type: 'buy_in', amount: 300 }, { type: 'buy_in', amount: 999, voided_at: 'x' }, { type: 'cash_out', amount: 100 }], error: null };
      default: return { data: [], error: null };
    }
  };
}

describe('sending scheduled reports', () => {
  beforeEach(() => { vi.stubEnv('SUPABASE_JWT_SECRET', 'test-secret'); vi.stubEnv('RESEND_API_KEY', ''); });
  afterEach(() => { vi.unstubAllEnvs(); });
  const chosen = (cadence, extra = {}) => ({ desk_customization: { tc_config: { scheduled_reports: { reports: ['daily_summary', 'tax_compliance'], cadence }, ...extra } } });

  it('sends the chosen reports to the owners once and records the day', async () => {
    const sb = fakeSb(roomAnswer({ settings: chosen('daily') }));
    const sent = [];
    const row = await runScheduledReports(sb, 7, { cadence: 'daily', closedKey: '2026-12-10', now: NOW, sendImpl: async (m) => { sent.push(m); return { ok: true }; } });
    expect(row).toMatchObject({ sent: 1, skipped: null, period_start: '2026-12-10' });
    expect(sent[0].to).toBe('owner@aces.com');
    expect(sent[0].text).toContain('Buy-Ins And Add-Ons: $300.00 (Day Before: $300.00; No Change)');
    expect(sent[0].text).toContain('Reportable Wins (W-2G): 1');
    const log = sb.inserts.find((i) => i.table === 'commander_system_log');
    expect(log.row).toMatchObject({ venue_id: 7, action: SCHEDULED_REPORT_ACTION, details: { cadence: 'daily', period_start: '2026-12-10', reports: ['daily_summary', 'tax_compliance'] } });
  });

  it('a recorded day is not sent again; switched off, other cadence and no choice send nothing', async () => {
    const never = async () => { throw new Error('must not send'); };
    expect((await runScheduledReports(fakeSb(roomAnswer({ settings: chosen('daily'), logged: [{ id: 'x' }] })), 7, { cadence: 'daily', closedKey: '2026-12-10', sendImpl: never })).skipped).toBe('already_sent');
    expect((await runScheduledReports(fakeSb(roomAnswer({ settings: chosen('daily', { owner_email_reports_enabled: false }) })), 7, { cadence: 'daily', closedKey: '2026-12-10', sendImpl: never })).skipped).toBe('switched_off');
    expect((await runScheduledReports(fakeSb(roomAnswer({ settings: chosen('weekly') })), 7, { cadence: 'daily', closedKey: '2026-12-10', sendImpl: never })).skipped).toBe('not_scheduled');
    expect((await runScheduledReports(fakeSb(roomAnswer({ settings: null })), 7, { cadence: 'weekly', sendImpl: never })).skipped).toBe('not_scheduled');
  });

  it('a failed read shows Unavailable for that report, never zero', async () => {
    const sb = fakeSb(roomAnswer({ settings: chosen('daily'), failTax: true }));
    const sections = await readScheduledSections(sb, 7, ['tax_compliance'], scheduledPeriod('daily', { closedKey: '2026-12-10' }), TZ, 0);
    expect(sections[0].unavailable).toBe(true);
    expect(sections[0].figures.every((f) => f.current === null)).toBe(true);
  });

  it('a failed send is reported and nothing is recorded', async () => {
    const sb = fakeSb(roomAnswer({ settings: chosen('daily') }));
    const row = await runScheduledReports(sb, 7, { cadence: 'daily', closedKey: '2026-12-10', sendImpl: async () => ({ ok: false, error: 'relay down' }) });
    expect(row).toMatchObject({ sent: 0, skipped: 'send_failed', error: 'relay down' });
    expect(sb.inserts).toHaveLength(0);
  });

  it('Close Day never waits past its budget for the email', async () => {
    const sb = fakeSb(roomAnswer({ settings: chosen('daily') }));
    const slow = () => new Promise(() => {});
    const row = await sendDailyReportsAfterClose(sb, 7, '2026-12-10', { budgetMs: 30, sendImpl: slow });
    expect(row.skipped).toBe('still_sending');
  });

  it('nothing is attempted without an email provider', async () => {
    vi.stubEnv('SUPABASE_JWT_SECRET', '');
    const row = await sendDailyReportsAfterClose(fakeSb(() => { throw new Error('no reads'); }), 7, '2026-12-10');
    expect(row.skipped).toBe('email_not_configured');
  });
});

describe('scheduled report wiring', () => {
  it('Close Day sends the daily reports after the close is saved, and the close never fails on them', () => {
    const src = read('pages/api/close-day.js');
    // R5 historical close safety: dispatch scheduled daily report for targetCloseDate (not always todayDateKey).
    const at = src.indexOf('sendDailyReportsAfterClose(supabase, venueId, targetCloseDate)');
    expect(at).toBeGreaterThan(src.indexOf("action: existingToday ? 'amend_close_day' : 'close_day'"));
    expect(src.slice(at - 200, at)).toContain('try {');
  });

  it('the weekly ones ride the ticket-authenticated Monday run', () => {
    const src = read('pages/api/internal/weekly-owner-report.js');
    expect(src).toContain("runScheduledReports(sb, venue.id, { cadence: 'weekly', dry, venue })");
    expect(src.indexOf("runScheduledReports(sb, venue.id")).toBeGreaterThan(src.indexOf('verifyRelayTicket('));
  });
});

describe('Send Now route', () => {
  it('refuses anything but POST and anyone without a manager session', async () => {
    vi.resetModules();
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardManager: async (_req, res) => { res.status(401).json({ success: false, error: 'Unauthorized' }); return null; },
    }));
    const { default: handler } = await import('../../pages/api/reports/scheduled-email.js');
    const res = () => ({ code: 0, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
    const r1 = res();
    await handler({ method: 'GET', headers: {}, socket: {} }, r1);
    expect(r1.code).toBe(405);
    const r2 = res();
    await handler({ method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.9' } }, r2);
    expect(r2.code).toBe(401);
    expect(r2.headers['Cache-Control']).toBe('private, no-store');
    vi.doUnmock('../../src/lib/commander/auth');
  });
});
