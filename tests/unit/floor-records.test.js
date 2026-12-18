/**
 * Floor records math (2026-12-11): percentiles, on-time dealer pushes,
 * must-move fill times, occupancy by hour, business-day and shift windows,
 * the Close Day checklist and the per-table timeline.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { REPORT_SHORTCUTS, reportToolHref } from '../../src/components/commander/reports/reportTools';
import {
  percentile, median, floorCallStats, dealerPushStats, mustMoveFillStats, occupancyByHour,
  resolveReportWindow, resolveDayRange, buildCloseoutChecklist, buildTableTimeline, activeHeldSeats,
  formatDurationSec, floorReportSections, tabletTableNumber,
} from '../../src/lib/commander/floorRecords';

const T0 = Date.parse('2026-12-10T18:00:00Z');
const at = (min) => new Date(T0 + min * 60000).toISOString();

describe('percentile', () => {
  it('interpolates between closest ranks', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([5, 1, 3])).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBeCloseTo(9.1, 10);
    expect(percentile([7], 90)).toBe(7);
  });
  it('is null with no finite values and ignores junk', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([null, 'x', NaN], 50)).toBeNull();
    expect(median([null, 10, 'x', 20])).toBe(15);
  });
});

describe('floorCallStats', () => {
  const calls = [
    { status: 'resolved', reason: 'chip_fill', created_at: at(0), responded_at: at(1) },
    { status: 'acknowledged', reason: 'chip_fill', created_at: at(0), responded_at: at(3) },
    { status: 'pending', reason: 'dispute', created_at: at(0), responded_at: null },
    { status: 'cancelled', reason: 'dispute', created_at: at(5), responded_at: at(4) },
  ];
  it('counts by status and reason, measures claims and never invents a resolve time', () => {
    const s = floorCallStats(calls);
    expect(s.total).toBe(4);
    expect(s.open).toBe(2);
    expect(s.by_status).toEqual({ resolved: 1, acknowledged: 1, pending: 1, cancelled: 1 });
    expect(s.by_reason).toEqual({ chip_fill: 2, dispute: 2 });
    // A claim before the call was made is not a measurement.
    expect(s.claim).toEqual({ measured: 2, median_sec: 120, p90_sec: 168 });
    expect(s.resolve).toEqual({ recorded: false, measured: 0, median_sec: null, p90_sec: null });
  });
});

describe('dealerPushStats', () => {
  it('rates each push by the gap since the previous dealer started on that table', () => {
    const s = dealerPushStats([
      { table_id: 'a', table_number: 1, dealer_name: 'Ann', started_at: at(0) },
      { table_id: 'a', table_number: 1, dealer_name: 'Bo', started_at: at(30) },
      { table_id: 'a', table_number: 1, dealer_name: 'Cy', started_at: at(65) },
      { table_id: 'a', table_number: 1, dealer_name: 'Di', started_at: at(100.5) },
      { table_id: 'b', table_number: 2, dealer_name: 'Ed', started_at: at(10) },
      { table_id: null, table_number: 3, dealer_name: 'Fi', started_at: at(0) },
      { table_id: null, table_number: 3, dealer_name: 'Gu', started_at: at(29) },
    ], 30);
    // Gaps: 30 (on time), 35 (on time, inside the 5 minute grace), 35.5 (late), 29 (on time).
    expect(s).toMatchObject({ interval_minutes: 30, grace_minutes: 5, total: 4, on_time: 3, late: 1, on_time_pct: 75 });
    expect(s.late_pushes).toEqual([{ table_number: 1, dealer_name: 'Di', previous_dealer_name: 'Cy', started_at: at(100.5), gap_minutes: 35.5 }]);
  });
  it('has no rate when there were no pushes', () => {
    expect(dealerPushStats([{ table_id: 'a', started_at: at(0) }], 30)).toMatchObject({ total: 0, on_time_pct: null });
  });
});

describe('mustMoveFillStats', () => {
  const move = (min, from, to, name = 'Pat') => ({ created_at: at(min), metadata: { from_table: from, to_table: to, player_name: name } });
  it('measures from the seat that opened on the receiving table to the transfer', () => {
    const s = mustMoveFillStats(
      [move(2, 5, 1), move(3, 5, 1, 'Lee'), move(200, 5, 1, 'Max'), move(10, 6, 2, 'Ned')],
      [
        { table_number: 1, ended_at: at(0.5) },
        { table_number: 1, ended_at: at(120) },
        { table_number: 2, ended_at: at(20) },
      ],
    );
    // Pat: 90s. Lee: the same open seat is not counted twice. Max: 80 minutes is over the window.
    // Ned: no seat had opened on table 2 before the transfer.
    expect(s.rows.map((r) => r.fill_sec)).toEqual([90, null, null, null]);
    expect(s).toMatchObject({ transfers: 4, measured: 1, median_sec: 90, p90_sec: 90 });
  });
});

describe('occupancyByHour', () => {
  it('counts tables with a game open and average seated players per hour', () => {
    const rows = occupancyByHour({
      start: at(0), end: at(180), timeZone: 'America/Chicago', now: T0 + 150 * 60000,
      games: [
        { table_id: 'a', started_at: at(-30), closed_at: at(50) },
        { table_id: 'b', created_at: at(70), closed_at: null },
      ],
      sessions: [
        { started_at: at(0), ended_at: at(30) },
        { started_at: at(0), ended_at: null },
      ],
    });
    expect(rows.map((r) => r.label)).toEqual(['12:00', '13:00', '14:00']);
    expect(rows[0]).toMatchObject({ tables_open: 1, seated_avg: 1.5 });
    expect(rows[1]).toMatchObject({ tables_open: 1, seated_avg: 1 });
    // Only 30 minutes of the last hour have happened.
    expect(rows[2]).toMatchObject({ tables_open: 1, seated_avg: 0.5 });
  });
  it('a business day has 25 hours when the clocks fall back and 23 when they spring forward', () => {
    const fall = resolveReportWindow({ date: '2026-11-01', timeZone: 'America/Chicago' });
    expect(occupancyByHour({ start: fall.start, end: fall.end, timeZone: 'America/Chicago', now: Date.parse('2030-01-01') })).toHaveLength(25);
    const spring = resolveReportWindow({ date: '2026-03-08', timeZone: 'America/Chicago' });
    expect(occupancyByHour({ start: spring.start, end: spring.end, timeZone: 'America/Chicago', now: Date.parse('2030-01-01') })).toHaveLength(23);
  });
});

describe('business-day windows', () => {
  it('the whole business day follows the venue zone and rollover hour', () => {
    expect(resolveReportWindow({ date: '2026-12-10', timeZone: 'America/Chicago' }))
      .toMatchObject({ key: '2026-12-10', start: '2026-12-10T06:00:00.000Z', end: '2026-12-11T06:00:00.000Z', shift: null });
    expect(resolveReportWindow({ date: '2026-12-10', timeZone: 'America/Chicago', rolloverHour: 4 }))
      .toMatchObject({ start: '2026-12-10T10:00:00.000Z', end: '2026-12-11T10:00:00.000Z' });
  });
  it('without a date it is the current business day, which before the rollover hour is yesterday', () => {
    const now = new Date('2026-12-11T08:30:00Z'); // 02:30 in Chicago
    expect(resolveReportWindow({ timeZone: 'America/Chicago', rolloverHour: 4, now }).key).toBe('2026-12-10');
    expect(resolveReportWindow({ timeZone: 'America/Chicago', rolloverHour: 0, now }).key).toBe('2026-12-11');
  });
  it('a shift past midnight stays in the business day it started', () => {
    expect(resolveReportWindow({ date: '2026-12-10', startTime: '20:00', endTime: '02:00', timeZone: 'America/Chicago', rolloverHour: 4 }))
      .toMatchObject({ start: '2026-12-11T02:00:00.000Z', end: '2026-12-11T08:00:00.000Z', shift: { start_time: '20:00', end_time: '02:00' } });
    // With a midnight rollover the shift is cut at the end of the business day.
    expect(resolveReportWindow({ date: '2026-12-10', startTime: '20:00', endTime: '02:00', timeZone: 'America/Chicago' }))
      .toMatchObject({ start: '2026-12-11T02:00:00.000Z', end: '2026-12-11T06:00:00.000Z' });
    expect(resolveReportWindow({ date: '2026-12-10', startTime: '10:00', timeZone: 'America/Chicago' }))
      .toMatchObject({ start: '2026-12-10T16:00:00.000Z', end: '2026-12-11T06:00:00.000Z' });
  });
  it('timeline ranges default to today and are limited to 7 business days', () => {
    const now = new Date('2026-12-10T20:00:00Z');
    expect(resolveDayRange({ timeZone: 'America/Chicago', now }))
      .toEqual({ from: '2026-12-10', to: '2026-12-10', start: '2026-12-10T06:00:00.000Z', end: '2026-12-11T06:00:00.000Z' });
    expect(resolveDayRange({ from: '2026-12-01', to: '2026-12-07', timeZone: 'America/Chicago' }).end).toBe('2026-12-08T06:00:00.000Z');
    expect(resolveDayRange({ from: '2026-12-01', to: '2026-12-08', timeZone: 'America/Chicago' }).error).toBe('Choose 7 Days Or Fewer');
    expect(resolveDayRange({ from: '2026-12-05', to: '2026-12-01', timeZone: 'America/Chicago' }).error).toMatch(/On Or After/);
  });
});

describe('buildCloseoutChecklist', () => {
  const now = T0;
  const base = {
    openTables: [], sessions: [], waitlist: [], floorCalls: [], heldTables: [], mustMoveGames: [], tablets: [], unavailable: [],
  };
  it('is clear when nothing is open', () => {
    const c = buildCloseoutChecklist(base, now);
    expect(c.clear).toBe(true);
    expect(c.blocking_count).toBe(0);
    expect(c.items.map((i) => i.key)).toEqual(['open_tables', 'timed_sessions', 'cashier_drawers', 'waitlist', 'floor_calls', 'held_seats', 'must_move', 'tablets_online']);
    expect(c.items.every((i) => !i.open)).toBe(true);
  });
  it('only the items the close refuses block; every open item links to its fix', () => {
    const c = buildCloseoutChecklist({
      ...base,
      openTables: [{ id: 't1', table_number: 4, game_type: 'NLH', stakes: '1/2' }],
      sessions: [{ id: 's1', table_number: 4, seat_number: 2, player_name: 'Ann' }],
      floorCalls: [{ id: 'c1', table_number: 4, reason: 'chip_fill' }],
      heldTables: [
        { id: 't1', table_number: 4, features: { held_seats: { 3: { player_name: 'Bo', expires_at: at(10) }, 5: { player_name: 'Old', expires_at: at(-1) } } } },
        { id: 't2', table_number: 6, features: { held_seats: { 1: null } } },
      ],
      mustMoveGames: [{ id: 'g1' }],
      tablets: [
        { device_id: 'v1-table-4-v2', last_heartbeat: at(-2) },
        { device_id: 'v1-table-6-v2', last_heartbeat: at(-6) },
        { device_id: 'v1-table-7-v2', last_heartbeat: null },
      ],
    }, now);
    const by = Object.fromEntries(c.items.map((i) => [i.key, i]));
    expect(c.blocking_count).toBe(2);
    expect(c.clear).toBe(false);
    expect(by.open_tables).toMatchObject({ blocking: true, open: true, count: 1, action: { href: '/commander/tables' } });
    expect(by.open_tables.entries).toEqual([{ label: 'Table 4 (NLH 1/2)', href: '/commander/floor?tableId=t1' }]);
    expect(by.timed_sessions).toMatchObject({ blocking: true, count: 1, action: { href: '/commander/time-billing' } });
    expect(by.floor_calls).toMatchObject({ blocking: false, count: 1, action: { href: '/commander/floor-calls' } });
    expect(by.floor_calls.entries[0].label).toBe('Table 4: Chip Fill');
    expect(by.held_seats).toMatchObject({ blocking: false, count: 1, detail: '1 Seat Held On 1 Table' });
    expect(by.must_move).toMatchObject({ blocking: false, count: 1, action: { href: '/commander/must-move' } });
    expect(by.tablets_online).toMatchObject({ blocking: false, informational: true, count: 1 });
    expect(by.tablets_online.entries).toEqual([{ label: 'Table 4 Tablet', href: '/commander/table-tablets' }]);
  });
  it('a blocking source that could not be read still blocks; an informational one does not', () => {
    const c = buildCloseoutChecklist({ ...base, unavailable: ['waitlist', 'tablets_online'] }, now);
    expect(c.blocking_count).toBe(1);
    expect(c.items.find((i) => i.key === 'tablets_online')).toMatchObject({ open: true, unavailable: true, blocking: false });
  });
  it('reads held seats and tablet numbers safely', () => {
    expect(activeHeldSeats({ features: null })).toEqual([]);
    expect(activeHeldSeats({ features: { held_seats: { 2: { player_name: 'A' } } } })).toEqual([{ seat: 2, player_name: 'A' }]);
    expect(tabletTableNumber('abc-table-12-v3')).toBe('12');
    expect(tabletTableNumber('lobby-tv')).toBeNull();
  });
});

describe('buildTableTimeline', () => {
  it('lists every recorded event of the table in time order inside the range', () => {
    const events = buildTableTimeline({
      table: { id: 't1', table_number: 4 },
      start: at(0), end: at(120),
      games: [{ game_type: 'NLH', stakes: '1/2', started_at: at(1), closed_at: at(110) }, { game_type: 'PLO', created_at: at(-60), closed_at: at(-5) }],
      rotations: [{ dealer_name: 'Ann', started_at: at(-10), ended_at: at(20) }, { dealer_name: 'Bo', started_at: at(20), ended_at: null }],
      calls: [
        { reason: 'chip_fill', status: 'resolved', called_by: 'Dealer Ann', responded_by: 's-1', created_at: at(5), responded_at: at(6) },
        { reason: 'dispute', status: 'pending', created_at: at(7) },
      ],
      sessions: [{ player_name: 'Cy', seat_number: 3, started_at: at(2), ended_at: at(90) }],
      transfers: [
        { created_at: at(40), actor_name: 'Floor Fay', metadata: { from_table: 9, to_table: 4, to_seat: 3, player_name: 'Di' } },
        { created_at: at(50), metadata: { from_table: 4, to_table: 1, player_name: 'Ed' } },
        { created_at: at(55), metadata: { from_table: 8, to_table: 1, player_name: 'Not Here' } },
      ],
      audits: [
        { created_at: at(30), actor_name: 'Mgr', changes: { features: { held_seats: { 3: { player_name: 'Gil' } } } } },
        { created_at: at(31), actor_name: 'Mgr', changes: { table_name: 'Rename Only' } },
        { created_at: at(60), changes: { features: { held_seats: {} } } },
      ],
      staffNames: { 's-1': 'Floor Fay' },
    });
    expect(events.map((e) => e.title)).toEqual([
      'Game Opened: NLH 1/2',
      'Session Started: Cy',
      'Floor Call: Chip Fill',
      'Floor Call Claimed: Chip Fill',
      'Floor Call: Dispute',
      'Dealer In: Bo',
      'Dealer Out: Ann',
      'Seat Holds Changed',
      'Must-Move In: Di',
      'Must-Move Out: Ed',
      'Seat Holds Changed',
      'Session Ended: Cy',
      'Game Closed: NLH 1/2',
    ]);
    const byTitle = (t) => events.filter((e) => e.title === t);
    expect(byTitle('Floor Call: Chip Fill')[0]).toMatchObject({ detail: 'Resolved By Floor Fay', actor: 'Dealer Ann' });
    expect(byTitle('Floor Call Claimed: Chip Fill')[0].actor).toBe('Floor Fay');
    expect(byTitle('Floor Call: Dispute')[0].detail).toBe('Still Open (Pending)');
    expect(byTitle('Seat Holds Changed').map((e) => e.detail)).toEqual(['Held: Seat 3 For Gil', 'All Seat Holds Released']);
    expect(byTitle('Must-Move In: Di')[0]).toMatchObject({ detail: 'From Table 9, To Seat 3', actor: 'Floor Fay' });
    // Events outside the range are left out (the PLO game, Ann's start).
    expect(events.every((e) => e.at >= at(0) && e.at < at(120))).toBe(true);
  });
});

describe('floor report export', () => {
  it('formats durations and builds Title Case CSV sections', () => {
    expect(formatDurationSec(null)).toBe('No Data');
    expect(formatDurationSec(45)).toBe('45s');
    expect(formatDurationSec(185)).toBe('3m 05s');
    expect(formatDurationSec(3720)).toBe('1h 02m');
    const sections = floorReportSections({
      time_zone: 'America/Chicago',
      floor_calls: floorCallStats([{ status: 'pending', reason: 'chip_fill', created_at: at(0), responded_at: at(2) }]),
      dealer_pushes: dealerPushStats([], 30),
      must_move: mustMoveFillStats([], []),
      occupancy: [{ label: '12:00', tables_open: 2, seated_avg: 9.5 }],
    });
    expect(sections.map((s) => s.title)).toEqual([
      'Floor Calls', 'Dealer Pushes (30 Minute Interval, 5 Minute Grace)', 'Late Pushes', 'Must-Move Fills', 'Table Occupancy By Hour',
    ]);
    expect(sections[0].rows).toContainEqual(['Median Time To Claim', '2m 00s']);
    expect(sections[0].rows).toContainEqual(['Median Time To Resolve', 'Not Recorded']);
    expect(sections[0].rows).toContainEqual(['Reason: Chip Fill', 1]);
    expect(sections[4].rows).toEqual([['12:00', 2, 9.5]]);
  });
});

describe('the screens are wired to the floor records', () => {
  const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  it('Close Day shows the checklist before the final confirm and a blocking item stops it', () => {
    const page = read('pages/commander/close-day.js');
    expect(page).toContain('(step === 3 || step === 4) && <CloseDayStep3BlindCount');
    const src = read('src/components/commander/close-day/CloseDayStep3BlindCount.jsx');
    const step3 = src.indexOf('Back To Z-Report');
    const list = src.indexOf('<CloseoutChecklist', step3);
    const confirm = src.indexOf('Confirm Close &amp; Lock Room', step3);
    expect(step3).toBeGreaterThan(0);
    expect(list).toBeGreaterThan(step3);
    expect(list).toBeLessThan(confirm);
    expect(src).toContain('disabled={pin.length !== 4 || verifying || checklistBlocking > 0}');
    expect(read('src/components/commander/ops/CloseoutChecklist.jsx')).toContain('/api/commander/floor/closeout-checklist');
  });
  it('every table tool row opens Table History, and the Reports hub opens the floor report', () => {
    expect(read('src/components/commander/tables/TableToolLinks.jsx')).toContain("import('./TableHistoryPanel')");
    expect(read('src/components/commander/tables/TableHistoryPanel.jsx')).toContain('/api/commander/tables/timeline');
    const floorShortcut = REPORT_SHORTCUTS.find((tool) => tool.label === 'End-Of-Shift Floor Report');
    expect(floorShortcut?.href).toBe('/commander/reports/staff-activity?tab=floor');
    expect(reportToolHref(floorShortcut, { range: 'month' })).toBe('/commander/reports/staff-activity?tab=floor');
    expect(read('pages/commander/reports/index.js')).toContain('<ReportToolCatalog onNavigate={navigateToReport} />');
    const catalog = read('src/components/commander/reports/ReportToolCatalog.jsx');
    expect(catalog).toContain('REPORT_SHORTCUTS.map');
    expect(catalog).toContain('onClick={() => onNavigate(tool)}');
    const staff = read('pages/commander/reports/staff-activity.js');
    expect(staff).toContain("router.query.tab === 'floor'");
    expect(staff).toContain('<FloorShiftReport');
    expect(read('src/components/commander/reports/FloorShiftReport.jsx')).toContain('/api/commander/reports/floor-shift');
  });
});
