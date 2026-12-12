/**
 * Reports & Systems, lane A (2026-12-11): Reports Hub, Tournament Results,
 * Daily Summary and Revenue. Each block pins a defect found in the page audit;
 * the reason is written beside it.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({}) }));

import { getDateRange as summaryRange } from '../../pages/api/reports/summary.js';
import { getDateRange as revenueRange, buildDailyChart } from '../../pages/api/reports/revenue.js';
import { tournamentMoney } from '../../src/lib/commander/tournamentMoney.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

function extractFunction(src, name) {
  const start = src.indexOf(`export function ${name}(`);
  if (start < 0) throw new Error(`${name} not found`);
  let depth = 0; let i = src.indexOf('{', src.indexOf(')', start));
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(start, i + 1).replace(/^export /, '');
}

const TZ = 'America/Chicago';
// 3:00 PM Central on Friday 2026-12-11.
const NOW = new Date('2026-12-11T21:00:00.000Z');
const TODAY_START = '2026-12-11T06:00:00.000Z';
const TODAY_END_EXCLUSIVE = '2026-12-12T06:00:00.000Z';
const TODAY_LAST_INSTANT = '2026-12-12T05:59:59.999Z';

describe('report windows end at the close of the business day', () => {
  // A window that ended at the request instant left out tonight's tournament
  // although its entries were already sold, so the hub's "Today" disagreed
  // with the Daily Summary for the same day.
  it('the hub summary covers the whole of today, with or without a date', () => {
    expect(summaryRange('today', TZ, undefined, undefined, undefined, 0, NOW)).toEqual({ start: TODAY_START, end: TODAY_LAST_INSTANT });
    expect(summaryRange('today', TZ, 'today', undefined, undefined, 0, NOW)).toEqual({ start: TODAY_START, end: TODAY_LAST_INSTANT });
    expect(summaryRange('today', TZ, '2026-12-11', undefined, undefined, 0, NOW)).toEqual({ start: TODAY_START, end: TODAY_LAST_INSTANT });
  });

  it('rolling windows also run to the end of today', () => {
    for (const range of ['week', 'month', 'quarter']) {
      expect(summaryRange(range, TZ, undefined, undefined, undefined, 0, NOW).end).toBe(TODAY_LAST_INSTANT);
      expect(revenueRange(range, undefined, undefined, TZ, 0, NOW).end).toBe(TODAY_END_EXCLUSIVE);
    }
    expect(revenueRange('today', undefined, undefined, TZ, 0, NOW)).toEqual({ start: TODAY_START, end: TODAY_END_EXCLUSIVE });
  });

  it('a 4 AM rollover moves both ends of the day', () => {
    const r = summaryRange('today', TZ, undefined, undefined, undefined, 4, NOW);
    expect(r).toEqual({ start: '2026-12-11T10:00:00.000Z', end: '2026-12-12T09:59:59.999Z' });
  });
});

describe('a bad range is refused, never answered as another period', () => {
  // The hub summary fell through to "today" and answered 200 for a custom
  // range with a missing or malformed start, and never checked the order.
  it('the hub summary', () => {
    expect(summaryRange('custom', TZ, undefined, '', '2026-12-10', 0, NOW)).toBeNull();
    expect(summaryRange('custom', TZ, undefined, '2026-12-01', undefined, 0, NOW)).toBeNull();
    expect(summaryRange('custom', TZ, undefined, '2026-13-01', '2026-12-10', 0, NOW)).toBeNull();
    expect(summaryRange('custom', TZ, undefined, '2026-12-10', '2026-12-01', 0, NOW)).toBeNull();
    expect(summaryRange('fortnight', TZ, undefined, undefined, undefined, 0, NOW)).toBeNull();
    expect(summaryRange('today', TZ, 'yesterday', undefined, undefined, 0, NOW)).toBeNull();
    expect(summaryRange('custom', TZ, undefined, '2026-12-01', '2026-12-01', 0, NOW))
      .toEqual({ start: '2026-12-01T06:00:00.000Z', end: '2026-12-02T05:59:59.999Z' });
  });

  it('the revenue report', () => {
    expect(revenueRange('custom', '2026-12-10', '2026-12-01', TZ, 0, NOW)).toBeNull();
    expect(revenueRange('custom', 'not-a-date', '2026-12-01', TZ, 0, NOW)).toBeNull();
    expect(revenueRange('decade', undefined, undefined, TZ, 0, NOW)).toBeNull();
    expect(revenueRange('custom', '2026-12-01', '2026-12-03', TZ, 0, NOW))
      .toEqual({ start: '2026-12-01T06:00:00.000Z', end: '2026-12-04T06:00:00.000Z' });
  });

  it('the pages say what is wrong instead of sending it', () => {
    for (const page of ['pages/commander/reports/index.js', 'pages/commander/reports/revenue.js']) {
      const src = read(page);
      expect(src).toContain("'Start Date Must Be On Or Before End Date'");
      // The early return used to leave the spinner up for good.
      expect(src).toMatch(/if \(rangeError\) \{[\s\S]{0,120}setLoading\(false\);/);
    }
    expect(read('pages/commander/reports/tournament-results.js')).toContain("'From Date Must Be On Or Before To Date'");
  });
});

describe('the revenue chart lists days that carry money', () => {
  // A free tournament added a $0.00 row for its day: "Daily Revenue Breakdown
  // (1 Days)" over an empty bar on a 30-day report.
  it('drops a day with nothing in it and keeps a day with only comps', () => {
    const chart = buildDailyChart({
      timeByDay: { '2026-12-09': 120 },
      membershipByDay: { '2026-12-09': 30.5 },
      tourneyFeesByDay: { '2026-12-10': 0 },
      compByDay: { '2026-12-08': 15 },
    });
    expect(chart.map((d) => d.date)).toEqual(['2026-12-08', '2026-12-09']);
    expect(chart[1]).toMatchObject({ total_revenue: 150.5, net_revenue: 150.5 });
    expect(chart[0]).toMatchObject({ total_revenue: 0, comps_cost: 15, net_revenue: -15 });
  });

  it('the heading counts days in the singular and the plural', () => {
    expect(read('pages/commander/reports/revenue.js')).toContain("{dailyChart.length === 1 ? 'Day' : 'Days'} With Activity");
  });

  it('the report reads every row instead of stopping at 5,000', () => {
    const src = read('pages/api/reports/revenue.js');
    // Cash, sessions, comps, and since the r3 sweep tournaments and entries.
    expect(src.match(/readSnapshotRows\(\(\) => getSupabase\(\)/g)).toHaveLength(5);
  });
});

describe('the revenue card counts the events it lists', () => {
  // tournaments.count was every row including cancelled events, which carry
  // no money and are not listed: "3 Events" over two rows.
  it('cancelled events are in neither number', () => {
    const tm = tournamentMoney(
      [
        { id: 1, status: 'completed', buyin_amount: 100, buyin_fee: 15 },
        { id: 2, status: 'registration', buyin_amount: 0, buyin_fee: 0 },
        { id: 3, status: 'cancelled', buyin_amount: 50, buyin_fee: 10 },
      ],
      [{ id: 'a', tournament_id: 1, status: 'active' }, { id: 'b', tournament_id: 2, status: 'active' }, { id: 'c', tournament_id: 3, status: 'active' }],
    );
    expect(tm.events).toBe(2);
    expect(tm.events_run).toBe(1);
    expect(tm.perEvent.size).toBe(2);
    const src = read('pages/api/reports/revenue.js');
    expect(src).toMatch(/count: tm\.events,\s+events_run: tm\.events_run,/);
    expect(src).not.toContain('count: tournaments.length');
  });
});

describe('tournament results show the overlay the house paid', () => {
  // prize_pool is max(collected, guarantee), so "guarantee > prize_pool" was
  // never true and Total Overlays read $0 for every event.
  const page = read('pages/commander/reports/tournament-results.js');
  const asNumber = (v, fallback = 0) => { const n = typeof v === 'number' ? v : Number(v); return Number.isFinite(n) ? n : fallback; };
  const lib = new Function('asNumber', `${extractFunction(page, 'eventPrizePool')}\n${extractFunction(page, 'eventOverlay')}\n${extractFunction(page, 'tournamentKpis')}\nreturn { eventPrizePool, eventOverlay, tournamentKpis };`)(asNumber);

  it('overlay is the pool less what the players put in', () => {
    expect(lib.eventOverlay({ prize_pool: 5000, collected_pool: 3200, guaranteed_pool: 5000 })).toBe(1800);
    expect(lib.eventOverlay({ prize_pool: 4500, collected_pool: 4500, guaranteed_pool: 3000 })).toBe(0);
    expect(lib.eventOverlay({ prize_pool: 0, collected_pool: 0 })).toBe(0);
  });

  it('an older API answer without collected_pool still estimates it', () => {
    expect(lib.eventOverlay({ prize_pool: 2000, current_entries: 15, buyin_amount: 100 })).toBe(500);
  });

  it('the totals add each event once', () => {
    const k = lib.tournamentKpis([
      { prize_pool: 5000, collected_pool: 3200, current_entries: 32, buyin_fee: 15 },
      { prize_pool: 1400, collected_pool: 1400, current_entries: 40, buyin_fee: 10 },
    ]);
    expect(k).toEqual({ events: 2, totalEntries: 72, totalPrizePools: 6400, totalHouseFees: 880, totalOverlay: 1800 });
  });

  it('the list API sends what the players put in beside the pool', () => {
    const api = read('pages/api/tournaments/index.js');
    expect(api).toMatch(/collected_pool: collectedPoolForRow\(t, byId\.get\(t\.id\) \|\| \[\]\)/);
  });

  it('a failed finishing order can be asked for again', () => {
    // The failure was cached as an empty list, so the error stayed until reload.
    expect(page).not.toMatch(/error: [^\n]*entries: \[\], showAll/);
    expect(page).toMatch(/if \(st\?\.loading \|\| Array\.isArray\(st\?\.entries\)\) return;/);
    expect(page).toContain('onClick={() => loadEntries(t.id)}');
  });
});

describe('the Daily Summary tells a missing ledger from an empty one', () => {
  const page = read('pages/commander/reports/daily-summary.js');

  it('money reads Unavailable, and nothing is exported, when the cashier ledger did not load', () => {
    expect(page).toContain("const money = (v) => (cashierLoaded ? fmtMoney(v) : 'Unavailable');");
    expect(page).toContain('const canExport = !loading && !loadError && cashierLoaded && Boolean(date);');
    expect(page.match(/disabled=\{!canExport\}/g)).toHaveLength(2);
  });

  it('no icon sits on top of a summary box', () => {
    const top = page.slice(page.indexOf('{/* Top Z-Report KPIs */}'), page.indexOf('{/* Category Breakdown + Floor Operations */}'));
    expect(top).not.toContain('header=');
    expect(top).not.toMatch(/<(Banknote|CreditCard|DollarSign|Users|BarChart3)\b/);
  });

  it('a zero reduction never reads as minus zero', () => {
    const fmtMoney = (v) => `$${Math.abs(Number(v) || 0).toFixed(2)}`;
    const src = page.slice(page.indexOf('function fmtNegative('));
    const fmtNegative = new Function('asNumber', 'fmtMoney', `${src.slice(0, src.indexOf('\n}\n') + 2)}\nreturn fmtNegative;`)((v) => Number(v) || 0, fmtMoney);
    expect(fmtNegative(0)).toBe('$0.00');
    expect(fmtNegative(12)).toBe('-$12.00');
    expect(page).not.toContain("{isNegative ? '-' : ''}");
  });

  it('times print on the venue clock and a cleared date is not sent', () => {
    expect(page).not.toMatch(/toLocaleTimeString\('en-US', \{ hour: '2-digit', minute: '2-digit' \}\) : ''/);
    expect(page.match(/fmtTxTime\(tx\.created_at, venueTimeZone\)/g).length).toBeGreaterThanOrEqual(3);
    expect(page).toContain("if (!isDateKey(next) || (today && next > today)) return;");
  });

  it('a live room event refreshes without replacing the report with a spinner', () => {
    for (const p of ['daily-summary.js', 'revenue.js', 'tournament-results.js']) {
      expect(read(`pages/commander/reports/${p}`)).toMatch(/useCommanderSync\(venueId \|\| '', \(\) => fetch\w+\(undefined, \{ silent: true \}\)/);
    }
  });
});

describe('the Daily Summary floor report counts the room the hub counts', () => {
  const api = read('pages/api/reports/daily.js');

  it('desk seatings are players, and games open across the rollover are tables', () => {
    expect(api).toContain('deskSeatings.forEach((w) => {');
    expect(api).toMatch(/\.from\('commander_games'\)[\s\S]{0,420}\.or\(`closed_at\.is\.null,closed_at\.gte\.\$\{startOfDay\}`\)/);
    expect(api).toContain("g.status === 'closed' && !g.closed_at");
  });

  it('cancelled events are not listed and a pool is never printed as zero beside entries', () => {
    expect(api).toContain('tournaments.filter((t) => tm.perEvent.has(String(t.id))).map(');
    expect(api).not.toContain('prizepool: Number(t.actual_prizepool || t.guaranteed_pool || 0)');
  });
});

describe('the Reports Hub exports the period on screen', () => {
  const page = read('pages/commander/reports/index.js');

  it('the packet waits for the selected period to load', () => {
    expect(page).toContain('const canExport = Boolean(summary) && !loading && !loadError && !rangeError;');
    expect(page.match(/disabled=\{!canExport\}/g)).toHaveLength(2);
  });

  it('the opening boxes carry a value and a label only', () => {
    const quick = page.slice(page.indexOf('function QuickStat('));
    expect(quick).not.toContain('header=');
    expect(quick).not.toMatch(/delta|Arrow/);
    expect(page).not.toContain("'Scheduled Events'");
  });
});
