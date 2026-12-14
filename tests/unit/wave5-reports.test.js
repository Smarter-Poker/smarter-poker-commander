/**
 * Wave 5C Regression Tests: Reports Hub & All 9 Sub-Reports
 * Proves all P0 bug fixes, systemic auth unification, CSV/HTML escaping,
 * interval-merging table-hour math, cashier Z-Report math, and Table Captain 1:1+ parity.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  escapeCsvCell,
  buildCsvString,
  escapeHtml,
  buildPrintReportHtml,
  computeZReportCashier,
  buildW2GPrintHtml,
} from '../../src/lib/commander/reportExport.js';
import { mergeIntervalsMs } from '../../pages/api/reports/summary.js';
import { mergeTimeIntervals } from '../../pages/api/reports/table-utilization.js';
import { REPORT_DISCOVERY_TOOLS } from '../../src/components/commander/reports/reportTools';
import { REPORT_TOOLS } from '../../src/lib/commander/cobaltWorkspaceTools';

const ROOT = process.cwd();
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const readCode = (p) => read(p)
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

describe('shared reportExport utility (CSV formula-injection + XSS-safe Print)', () => {
  it('escapes formula injection prefixes (=, +, -, @, tab, CR) and RFC 4180 quotes', () => {
    expect(escapeCsvCell('=SUM(A1:A10)')).toBe(`"'=SUM(A1:A10)"`);
    expect(escapeCsvCell('+1+1')).toBe(`"'+1+1"`);
    expect(escapeCsvCell('-2+3')).toBe(`"'-2+3"`);
    expect(escapeCsvCell('@cmd')).toBe(`"'@cmd"`);
    expect(escapeCsvCell('\t=1')).toBe(`"'\t=1"`);
    expect(escapeCsvCell('Hello, "World"')).toBe(`"Hello, ""World"""`);
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell('Plain Value')).toBe('Plain Value');
  });

  it('builds single-table and multi-section CSV strings safely', () => {
    const single = buildCsvString({
      headers: ['Player', 'Amount'],
      rows: [['=Evil', '$100.00']],
    });
    expect(single).toBe('Player,Amount\n"\'=Evil",$100.00');

    const multi = buildCsvString({
      sections: [
        { title: 'Summary', headers: ['Metric', 'Value'], rows: [['Net', '$500']] },
        { title: 'Details', headers: ['Name'], rows: [['Alice']] },
      ],
    });
    expect(multi).toContain('Summary\nMetric,Value\nNet,$500\n\nDetails\nName\nAlice');
  });

  it('strictly HTML-escapes all print report fields to block XSS', () => {
    expect(escapeHtml('<script>alert("x")</script> & \'test\'')).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;test&#39;'
    );
    const html = buildPrintReportHtml({
      title: 'Shift Report <img src=x onerror=alert(1)>',
      venueName: 'Club & Lounge',
      summaryPairs: [{ label: '<b>Net</b>', value: '$100' }],
      sections: [
        {
          title: 'Ledger',
          headers: ['Player', 'Notes'],
          rows: [['<script>evil()</script>', 'Paid "Cash"']],
        },
      ],
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;evil()&lt;/script&gt;');
    expect(html).toContain('Club &amp; Lounge');
  });
});

describe('P0 Fix: Table Utilization & Summary interval merging (no 9x seat-hour inflation)', () => {
  it('merges 9 concurrent 1-hour player seat sessions at 1 table into 1.0 table-open hour', () => {
    const base = Date.UTC(2026, 10, 1, 20, 0, 0);
    const oneHour = 60 * 60 * 1000;
    const nineSeats = Array.from({ length: 9 }, (_, i) => [base + i * 1000, base + oneHour]);

    const mergedUtilHours = mergeTimeIntervals(nineSeats) / oneHour;
    const mergedSummaryHours = mergeIntervalsMs(nineSeats) / oneHour;

    expect(mergedUtilHours).toBeCloseTo(1.0, 5);
    expect(mergedSummaryHours).toBeCloseTo(1.0, 5);
  });

  it('sums disjoint intervals and merges overlapping partial intervals accurately', () => {
    const base = Date.UTC(2026, 10, 1, 18, 0, 0);
    const h = 3600000;
    const intervals = [
      [base, base + 2 * h],         // 18:00-20:00
      [base + 1 * h, base + 3 * h], // 19:00-21:00 -> merged 3h
      [base + 5 * h, base + 6 * h], // 23:00-00:00 -> +1h = 4h total
    ];
    expect(mergeTimeIntervals(intervals) / h).toBe(4);
    expect(mergeIntervalsMs(intervals) / h).toBe(4);
  });
});

describe('P0 Fix: Daily Summary Z-Report cashier calculation', () => {
  it('includes time_purchase & membership, deducts cash_out, and excludes voided_at rows', () => {
    const txns = [
      { id: '1', type: 'buy_in', amount: 500, payment_method: 'cash', voided_at: null },
      { id: '2', type: 'time_purchase', amount: 120, payment_method: 'card', voided_at: null },
      { id: '3', type: 'membership', amount: 60, payment_method: 'cash', voided_at: null },
      { id: '4', type: 'cash_out', amount: 200, payment_method: 'cash', voided_at: null },
      // Real void stamped via PATCH /api/commander/cashier with voided_at (must be excluded!)
      { id: '5', type: 'time_purchase', amount: 999, payment_method: 'cash', voided_at: '2026-11-28T22:00:00Z', void_reason: 'Duplicate Charge' },
      { id: '6', type: 'void', amount: 50, payment_method: 'cash', voided_at: null },
    ];

    const res = computeZReportCashier(txns);

    expect(res.time.total).toBe(120);
    expect(res.time.count).toBe(1);
    expect(res.membership.total).toBe(60);
    expect(res.membership.count).toBe(1);
    expect(res.buyIn.total).toBe(500);
    expect(res.houseRevenue).toBe(180); // time (120) + membership (60)
    expect(res.grossMoneyIn).toBe(680); // buy_in (500) + time (120) + membership (60)
    expect(res.totalCashOuts).toBe(200);
    expect(res.netDrop).toBe(480); // 680 - 200
    expect(res.cashTotal).toBe(560); // 500 + 60 (voided 999 excluded!)
    expect(res.cardTotal).toBe(120);
    expect(res.expectedCashDrawer).toBe(360); // 560 cash in - 200 cash out
    expect(res.voids.count).toBe(2);
    expect(res.totalVoids).toBe(1049);
  });
});

describe('P0 Fix: W-2G Print HTML escapes XSS & preserves payer EIN/address', () => {
  it('escapes HTML tags and renders payer EIN and address', () => {
    const html = buildW2GPrintHtml({
      tax_year: 2026,
      payer_name: 'Ace Club <script>alert(1)</script>',
      payer_ein: '12-3456789',
      payer_address: '100 Main St, Austin, TX 78701',
      winner_name: '<b>Bob</b>',
      box1_reportable_winnings: 8500,
      box2_date_won: '2026-11-28',
      box3_wager_type: 'Poker Tournament',
      box4_federal_withheld: 0,
      box5_transaction: 'Poker Tournament - Proceeds: $9000.00, Wager: $500.00',
      box7_identical_winnings: 0,
    });

    expect(html).not.toContain('<script>');
    expect(html).toContain('Ace Club &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('12-3456789');
    expect(html).toContain('100 Main St, Austin, TX 78701');
    expect(html).toContain('&lt;b&gt;Bob&lt;/b&gt;');
  });
});

describe('Systemic Auth, Multi-Tenant & Schema P0 Regression Checks (API Routes)', () => {
  const reportApis = [
    'pages/api/reports/summary.js',
    'pages/api/reports/revenue.js',
    'pages/api/reports/table-utilization.js',
    'pages/api/reports/waitlist-metrics.js',
    'pages/api/reports/daily.js',
    'pages/api/reports/export.js',
    'pages/api/reports/audit-logs.js',
    'pages/api/tax/w2g.js',
  ];

  for (const file of reportApis) {
    it(`${file} uses guardStaff/guardManager + denyCrossVenue + Cache-Control private, no-store (no Bearer-only auth)`, () => {
      const src = read(file);
      expect(src).toMatch(/\b(guardStaff|guardManager)\s*\(/);
      expect(src).toMatch(/\bdenyCrossVenue\s*\(/);
      expect(src).toContain("'Cache-Control', 'private, no-store'");
      expect(src).not.toMatch(/req\.headers\.authorization/);
      expect(src).not.toMatch(/\.eq\('user_id',\s*user\.id\)/);
    });
  }

  it('table-utilization.js filters commander_table_sessions on started_at (never created_at) and uses venue TZ', () => {
    const src = readCode('pages/api/reports/table-utilization.js');
    const sessionsBlock = src.match(/\.from\('commander_table_sessions'\)[\s\S]*?\.lte\([^)]+\)/);
    expect(sessionsBlock).toBeTruthy();
    // 2026-12-11: the read is every session that OVERLAPS the window (started
    // on or before its end, still open or ended on or after its start).
    expect(sessionsBlock[0]).toContain(".lte('started_at'");
    expect(src).toContain('ended_at.is.null,ended_at.gte.');
    expect(sessionsBlock[0]).not.toContain("'created_at'");
    expect(src).not.toContain('commander_tournament_entries');
    expect(src).toMatch(/\bzonedParts\s*\(/);
    expect(src).toContain('weekly_heatmap');
    expect(src).toContain('seat_occupancy_percent');
  });

  it('waitlist-metrics.js selects real columns (player_phone, last_called_at, seated_at) and throws on DB error', () => {
    const src = read('pages/api/reports/waitlist-metrics.js');
    expect(src).toContain('player_phone');
    expect(src).toContain('last_called_at');
    expect(src).toContain('seated_at');
    expect(src).not.toMatch(/select\([^)]*\b(called_at|removed_at|updated_at)\b/);
    expect(src).not.toMatch(/select\([^)]*,\s*phone\b/);
    expect(src).toMatch(/if\s*\(error\)\s*\{[\s\S]*?throw error;/);
    expect(src).toMatch(/\bzonedParts\s*\(/);
    expect(src).toContain('abandonment_rate');
    expect(src).toContain('avg_call_to_seat_minutes');
    expect(src).toContain('signup_sources');
  });

  it('summary.js uses real house revenue and real merged table hours (no fake 0.6 cap or prize pool revenue)', () => {
    // the period arithmetic lives in src/lib/commander/periodMetrics.js, shared with the weekly owner email
    const src = read('pages/api/reports/summary.js') + read('src/lib/commander/periodMetrics.js');
    expect(src).not.toContain('* 0.6');
    expect(src).toContain('time_purchase');
    expect(src).toContain('membership');
    expect(src).toContain('tournamentMoney('); // fee rule lives in src/lib/commander/tournamentMoney.js
    expect(src).toContain('prev_period');
    expect(src).toContain('deltas');
  });

  it('revenue.js includes memberships, add-ons, venue-TZ grouping, and batch tournament entries (no N+1)', () => {
    const src = read('pages/api/reports/revenue.js');
    expect(src).toContain("'membership'");
    expect(src).toContain('tournamentMoney('); // add-on rule lives in src/lib/commander/tournamentMoney.js
    // Batched by 100 ids a request since the r3 sweep (still no N+1).
    expect(src).toMatch(/\.in\('tournament_id',\s*(tournamentIds|chunk)\)/);
    expect(src).toMatch(/businessDateKey\(/);
    expect(src).not.toMatch(/created_at\?\.split\('T'\)\[0\]/);
  });

  it('export.js replaces broken UUID-mismatched commander_sessions with commander_table_sessions', () => {
    const src = read('pages/api/reports/export.js');
    expect(src).toContain('commander_table_sessions');
    expect(src).not.toContain("'commander_sessions'");
  });

  it('tax/w2g.js counts ALL ungenerated reportable events as pending (not gated on withholding_required)', () => {
    const src = read('pages/api/tax/w2g.js');
    expect(src).toMatch(/w2g_pending_count:\s*enriched\.filter\(\(e\)\s*=>\s*!e\.w2g_generated\)\.length/);
    expect(src).not.toMatch(/!e\.w2g_generated\s*&&\s*e\.withholding_required/);
    expect(src).toContain('ytd_by_player');
    expect(src).toContain('create_event');
  });
});

describe('UI P0 Regression & #SmarterDesign Parity Checks (All 10 Report Pages)', () => {
  const reportPages = [
    'pages/commander/reports/index.js',
    'pages/commander/reports/daily-summary.js',
    'pages/commander/reports/revenue.js',
    'pages/commander/reports/player-activity.js',
    'pages/commander/reports/staff-activity.js',
    'pages/commander/reports/table-utilization.js',
    'pages/commander/reports/waitlist-metrics.js',
    'pages/commander/reports/tournament-results.js',
    'pages/commander/reports/tax-compliance.js',
    'pages/commander/reports/analytics-daily.js',
  ];

  for (const file of reportPages) {
    it(`${file} uses CommanderLayout, LoadError, reportExport, and dark #SmarterDesign (no #F0F2F5)`, () => {
      const src = read(file);
      expect(src).toContain('<CommanderLayout');
      expect(src).toContain('<LoadError');
      expect(src).toContain('reportExport');
      expect(src).not.toContain('#F0F2F5');
    });
  }

  it('player-activity.js passes required venue_id and reads real columns (last_visit, total_visits, membership_tier)', () => {
    const src = read('pages/commander/reports/player-activity.js');
    expect(src).toMatch(/\/api\/commander\/members\?venue_id=\$\{venueId\}/);
    expect(src).toContain('last_visit');
    expect(src).toContain('total_visits');
    expect(src).toContain('membership_tier');
    expect(src).not.toContain('last_checkin');
    expect(src).not.toContain('visit_count');
  });

  it('tournament-results.js passes venue_id + status=completed + sort=desc (never hits cross-venue public branch)', () => {
    const src = read('pages/commander/reports/tournament-results.js');
    expect(src).toContain("venue_id: String(venueId)");
    expect(src).toContain("status: 'completed'");
    expect(src).toContain("sort: 'desc'");
  });

  it('staff-activity.js calls venue-scoped /api/commander/reports/audit-logs (never blocked /admin/audit-logs)', () => {
    const src = read('pages/commander/reports/staff-activity.js');
    expect(src).toContain('/api/commander/reports/audit-logs');
    expect(src).not.toContain('/api/commander/admin/audit-logs');
    expect(src).toContain('onLoadMore={handleLoadMoreAudit}');
    expect(src).toContain('hasMore={auditHasMore}');
  });

  it('tax-compliance.js has dynamic tax years, PATCH wiring, no player_ssn_last4, and no premature win.close()', () => {
    const src = readCode('pages/commander/reports/tax-compliance.js');
    expect(src).not.toContain('[2026, 2025, 2024]');
    expect(src).not.toContain('player_ssn_last4');
    expect(src).not.toContain('win.close()');
    expect(src).toContain("method: 'PATCH'");
    expect(src).toContain('player_acknowledged');
  });

  it('the Reports Hub catalog retains all 13 reporting & intelligence screens within the full 20 tools', () => {
    const src = read('pages/commander/reports/index.js');
    const destinations = REPORT_DISCOVERY_TOOLS.map((tool) => tool.href);
    expect(destinations).toEqual(REPORT_TOOLS.map((tool) => tool.href));
    expect(new Set(destinations).size).toBe(20);
    expect(src).toContain('<ReportToolCatalog onNavigate={navigateToReport} />');
    expect(src).toContain('router.push(reportToolHref(report, { range: dateRange, start: customStart, end: customEnd }))');
    for (const target of [
      '/commander/reports/daily-summary',
      '/commander/reports/revenue',
      '/commander/reports/table-utilization',
      '/commander/reports/waitlist-metrics',
      '/commander/reports/player-activity',
      '/commander/reports/tournament-results',
      '/commander/reports/staff-activity',
      '/commander/reports/tax-compliance',
      '/commander/reports/analytics-daily',
      '/commander/analytics',
      '/commander/activity',
      '/commander/churn-prediction',
      '/commander/exports',
    ]) {
      expect(destinations).toContain(target);
    }
  });
});
