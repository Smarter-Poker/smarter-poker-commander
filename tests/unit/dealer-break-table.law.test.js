/**
 * Owner rule 2026-12-22: a cash or tournament table can be a break table.
 * The dealer pushed out of one goes on break for 30 minutes and comes back by
 * themselves, unless they sign into another table first.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createMemoryDb } from './helpers/memoryDb';
import {
  BREAK_TABLE_BREAK_MINUTES,
  BREAK_TABLE_BREAK_MS,
  breakTableAssignment,
  carryBreakTableMark,
  isBreakTable,
  markBreakTableRotation,
  sendRelievedDealerToBreak,
  settleBreakTableBreaks,
  splitStringAtBreakTables,
  withBreakTableMark,
} from '../../src/lib/commander/dealerBreakTable';

import { pickIncomingDealer } from '../../src/lib/commander/dealerString';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const T0 = Date.parse('2026-12-22T20:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

describe('the break table mark', () => {
  it('is thirty minutes', () => {
    expect(BREAK_TABLE_BREAK_MINUTES).toBe(30);
    expect(breakTableAssignment().label).toBe('Break (30 Min)');
  });

  it('lives in features and keeps everything else there', () => {
    const features = { rule_tags: ['Bomb Pot'], maintenance_history: [{ id: 1 }] };
    const on = withBreakTableMark(features, true);
    expect(isBreakTable({ features: on })).toBe(true);
    expect(on.rule_tags).toEqual(['Bomb Pot']);
    expect(on.maintenance_history).toEqual([{ id: 1 }]);
    const off = withBreakTableMark(on, false);
    expect(isBreakTable({ features: off })).toBe(false);
    expect(off.rule_tags).toEqual(['Bomb Pot']);
    expect(features).toEqual({ rule_tags: ['Bomb Pot'], maintenance_history: [{ id: 1 }] });
  });

  it('is only ever true for the exact mark', () => {
    expect(isBreakTable(null)).toBe(false);
    expect(isBreakTable({ features: null })).toBe(false);
    expect(isBreakTable({ features: ['dealer_break_table'] })).toBe(false);
    expect(isBreakTable({ features: { dealer_break_table: 'yes' } })).toBe(false);
  });

  it('survives a screen saving its own older copy of features', () => {
    const existing = { dealer_break_table: true, rule_tags: ['Stream'] };
    expect(carryBreakTableMark({ rule_tags: [] }, existing)).toEqual({ rule_tags: [], dealer_break_table: true });
    expect(carryBreakTableMark({ rule_tags: [], dealer_break_table: false }, existing)).toEqual({ rule_tags: [], dealer_break_table: false });
    expect(carryBreakTableMark({ rule_tags: [] }, { rule_tags: [] })).toEqual({ rule_tags: [] });
  });
});

describe('a break table cuts the dealer string', () => {
  const slots = [1, 2, 3, 4, 5].map((n) => ({ table_id: `t${n}` }));
  const cut = (ids) => splitStringAtBreakTables(slots, (s) => ids.includes(s.table_id)).map((p) => p.map((s) => s.table_id));

  it('no break table: one string, as before', () => {
    expect(cut([])).toEqual([['t1', 't2', 't3', 't4', 't5']]);
  });
  it('the last table being a break table does not cut anything', () => {
    expect(cut(['t5'])).toEqual([['t1', 't2', 't3', 't4', 't5']]);
  });
  it('a break table in the middle ends one part and starts the next', () => {
    expect(cut(['t2'])).toEqual([['t1', 't2'], ['t3', 't4', 't5']]);
    expect(cut(['t1', 't3'])).toEqual([['t1'], ['t2', 't3'], ['t4', 't5']]);
  });
});

describe('the dealer pushed out of a break table', () => {
  let db;
  beforeEach(() => {
    db = createMemoryDb({
      commander_dealers: [
        { id: 'out', venue_id: 12, current_status: 'dealing', break_started_at: null },
        { id: 'in', venue_id: 12, current_status: 'dealing', break_started_at: null },
        { id: 'hand', venue_id: 12, current_status: 'on_break', break_started_at: iso(T0 - 3 * 60 * 60000) },
      ],
      commander_dealer_rotations: [
        { id: 'rot-out', venue_id: 12, dealer_id: 'out', table_number: 4, started_at: iso(T0 - 30 * 60000), ended_at: iso(T0), break_after: null },
        { id: 'rot-in', venue_id: 12, dealer_id: 'in', table_number: 4, started_at: iso(T0), ended_at: null, break_after: null },
      ],
    });
  });
  const dealer = (id) => db.tables.commander_dealers.find((d) => d.id === id);

  it('goes on break from the moment they were relieved, due back in thirty minutes', async () => {
    const rest = await sendRelievedDealerToBreak(db.client, { venueId: 12, dealerId: 'out', rotationId: 'rot-out' });
    expect(rest.onBreak).toBe(true);
    expect(rest.break_ends_at).toBe(iso(T0 + BREAK_TABLE_BREAK_MS));
    expect(dealer('out').current_status).toBe('on_break');
    expect(dealer('out').break_started_at).toBe(iso(T0));
    expect(db.tables.commander_dealer_rotations.find((r) => r.id === 'rot-out').break_after).toBe(true);
  });

  it('is left alone when they are already seated at another table', async () => {
    db.tables.commander_dealer_rotations.push({ id: 'rot-next', venue_id: 12, dealer_id: 'out', table_number: 5, started_at: iso(T0), ended_at: null });
    const rest = await sendRelievedDealerToBreak(db.client, { venueId: 12, dealerId: 'out', rotationId: 'rot-out' });
    expect(rest.onBreak).toBe(false);
    expect(dealer('out').current_status).toBe('dealing');
  });

  it('is not put on break against a rotation that is still open', async () => {
    const rest = await sendRelievedDealerToBreak(db.client, { venueId: 12, dealerId: 'in', rotationId: 'rot-in' });
    expect(rest.onBreak).toBe(false);
    expect(dealer('in').current_status).toBe('dealing');
  });

  it('is still out at 29 minutes and back to available at 30, without anyone pressing Return', async () => {
    await sendRelievedDealerToBreak(db.client, { venueId: 12, dealerId: 'out', rotationId: 'rot-out' });
    const early = await settleBreakTableBreaks(db.client, 12, T0 + 29 * 60000);
    expect(early.get('out')).toBe(iso(T0 + BREAK_TABLE_BREAK_MS));
    expect(dealer('out').current_status).toBe('on_break');
    const due = await settleBreakTableBreaks(db.client, 12, T0 + 30 * 60000);
    expect(due.has('out')).toBe(false);
    expect(dealer('out').current_status).toBe('available');
    expect(dealer('out').break_started_at).toBeNull();
  });

  it('a break started by hand is never ended by the timer', async () => {
    await settleBreakTableBreaks(db.client, 12, T0 + 24 * 60 * 60000);
    expect(dealer('hand').current_status).toBe('on_break');
  });

  it('signing into another table ends the break, and the timer then has nothing to release', async () => {
    await sendRelievedDealerToBreak(db.client, { venueId: 12, dealerId: 'out', rotationId: 'rot-out' });
    Object.assign(dealer('out'), { current_status: 'dealing', break_started_at: null });
    await settleBreakTableBreaks(db.client, 12, T0 + 45 * 60000);
    expect(dealer('out').current_status).toBe('dealing');
  });

  it('the string push marks the rotation and writes nothing about the dealer', async () => {
    Object.assign(dealer('out'), { current_status: 'on_break', break_started_at: iso(T0) });
    const endsAt = await markBreakTableRotation(db.client, { venueId: 12, dealerId: 'out', rotationId: 'rot-out' });
    expect(endsAt).toBe(iso(T0 + BREAK_TABLE_BREAK_MS));
    expect(db.writes.filter((w) => w.table === 'commander_dealers')).toHaveLength(0);
    const running = await settleBreakTableBreaks(db.client, 12, T0 + 60000);
    expect(running.get('out')).toBe(endsAt);
  });
});

describe('every way a dealer pushes in uses the one rule', () => {
  it('the table tablet scan, the staff scan, the floor assignment, the string and the tournament push', () => {
    for (const file of [
      'pages/api/dealer/scan-in.js',
      'pages/api/tables/dealer-scan.js',
      'pages/api/dealers/rotations.js',
      'pages/api/tournaments/[id]/dealers.js',
    ]) {
      const src = read(file);
      expect(src, file).toMatch(/from '[./]+src\/lib\/commander\/dealerBreakTable'/);
      expect(src, file).toMatch(/isBreakTable\(/);
      expect(src, file).toMatch(/sendRelievedDealerToBreak\(/);
    }
    const string = read('pages/api/dealers/push-string.js');
    expect(string).toMatch(/splitStringAtBreakTables\(/);
    expect(string).toMatch(/markBreakTableRotation\(/);
  });

  it('signing into a table clears the break on both scan routes', () => {
    for (const file of ['pages/api/dealer/scan-in.js', 'pages/api/tables/dealer-scan.js']) {
      expect(read(file), file).toMatch(/current_status: 'dealing', break_started_at: null/);
    }
  });

  it('the roster reads release finished breaks before they answer', () => {
    for (const file of [
      'pages/api/dealers/index.js',
      'pages/api/dealers/rotation.js',
      'pages/api/dealers/push-string.js',
      'pages/api/tournaments/[id]/dealers.js',
    ]) {
      expect(read(file), file).toMatch(/settleBreakTableBreaks\(/);
    }
  });

  it('only floor and above can mark a break table', () => {
    const route = read('pages/api/tables/dealer-break-table.js');
    expect(route).toMatch(/denyUnlessRole\(res, staff, SUPERVISOR_ROLES/);
    expect(route).toMatch(/denyCrossVenue\(res, staff, table/);
    expect(route).toMatch(/withBreakTableMark\(table\.features, body\.break_table\)/);
  });
});

describe('the thirty minutes are kept', () => {
  const resting = (id, extra) => ({ id, current_status: 'on_break', break_started_at: iso(Date.now() - 5 * 60000), ...extra });
  const timed = resting('timed', { break_ends_at: iso(Date.now() + 25 * 60000) });

  it('an automatic pick never pulls a dealer off a timed break, even when nobody else is left', () => {
    expect(pickIncomingDealer({ dealers: [timed], dealingIds: [] })).toBeNull();
    expect(pickIncomingDealer({ dealers: [timed, resting('hand')], dealingIds: [] }).id).toBe('hand');
    expect(pickIncomingDealer({ dealers: [{ ...timed, break_ends_at: iso(Date.now() - 1000) }], dealingIds: [] }).id).toBe('timed');
  });
});
