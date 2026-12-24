/**
 * Cage exception watch (2026-12-22): classification, baseline and thresholds,
 * the manager route (guards, venue scope, 503) and the nightly log helper.
 * Nothing looked across voids, refunds and manual payouts before; these pin
 * that the watch sees them and that a quiet day never flags.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';
import {
  BASELINE_DAYS, EVENT_CANCEL_VOID_REASON, METRIC_FLOORS, OWN_VOID_FLAG_AMOUNT,
  buildCageExceptionWatch, isEntryOrPromotionPayout, judgeSpike, median, percentile, rowEvents,
} from '../../src/lib/commander/cageExceptionWatch';
import { addDaysToKey } from '../../src/lib/commander/businessDate';

const boundary = vi.hoisted(() => ({ client: null, staff: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ from: (...a) => boundary.client.from(...a) }) }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: async () => boundary.staff }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({ fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 6 }) }));
const { default: handler } = await import('../../pages/api/cashier/exception-watch');
const { cageExceptionFlagsForLog } = await import('../../src/lib/commander/cageExceptionWatchRead');

const root = path.resolve(__dirname, '../..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const CTX = { timeZone: 'America/Chicago', rolloverHour: 6 };
const DAY = '2026-12-20';
// Chicago is UTC-6 in December: local hh:mm on key -> ISO.
const at = (key, hh, mm = 0) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh + 6, mm)).toISOString();
};
let seq = 0;
const row = (over) => ({ id: ++seq, venue_id: 7, type: 'buy_in', amount: 100, notes: '', payment_method: 'cash',
  processed_by: 'A', voided_by: null, voided_at: null, void_reason: null, created_at: at(DAY, 20), ...over });
const voidOf = (key, over = {}) => row({ created_at: at(key, 20), voided_at: at(key, 20, 30), voided_by: 'A', void_reason: 'Keyed Wrong', ...over });

describe('classification', () => {
  it('a void counts for the voider on the void day, with own, buy-in, refund, quick and after-close facets', () => {
    const own = rowEvents(voidOf(DAY, { processed_by: 'A', voided_at: at(DAY, 20, 2) }), CTX).events[0];
    expect(own).toMatchObject({ kind: 'void', staff_id: 'A', business_date: DAY });
    expect(own.metrics).toEqual(['voids', 'own_voids', 'buy_in_voids', 'quick_voids']);

    const other = rowEvents(voidOf(DAY, { processed_by: 'B', type: 'cash_out' }), CTX).events[0];
    expect(other.metrics).toEqual(['voids', 'refunds']); // 30 minutes old: the cashier screen calls it a Refund

    const membership = rowEvents(voidOf(DAY, { type: 'membership', processed_by: 'B', voided_at: at(DAY, 20, 1) }), CTX).events[0];
    expect(membership.metrics).toContain('refunds');
    expect(membership.metrics).not.toContain('quick_voids');
    const card = rowEvents(voidOf(DAY, { type: 'time_purchase', notes: 'Time Purchase: 60 minutes [MEMBER:x]', processed_by: 'B', voided_at: at(DAY, 20, 1) }), CTX).events[0];
    expect(card.metrics).toContain('refunds');

    // Rung on the 19th, voided the next business day: a finished day changed.
    const late = rowEvents(row({ created_at: at('2026-12-19', 22), voided_at: at(DAY, 21), voided_by: 'A', processed_by: 'B' }), CTX).events[0];
    expect(late.business_date).toBe(DAY);
    expect(late.metrics).toContain('after_close_voids');
  });

  it('uses the venue rollover: 3 AM belongs to the previous business day', () => {
    const r = voidOf('2026-12-21', { created_at: at('2026-12-21', 2), voided_at: at('2026-12-21', 3) });
    const ev = rowEvents(r, CTX).events[0];
    expect(ev.business_date).toBe(DAY);
    expect(ev.metrics).not.toContain('after_close_voids');
  });

  it('never counts void audit rows, and sets whole-event cancellations aside', () => {
    expect(rowEvents(row({ type: 'void', voided_at: null, notes: 'VOID - TX #5' }), CTX).events).toEqual([]);
    const cancel = rowEvents(voidOf(DAY, { void_reason: EVENT_CANCEL_VOID_REASON }), CTX);
    expect(cancel).toEqual({ events: [], excluded: 1 });
  });

  it('a manual payout is a live cash-out not tied to a tournament entry or a promotion', () => {
    const manual = row({ type: 'cash_out', amount: 300 });
    expect(rowEvents(manual, CTX).events[0]).toMatchObject({ kind: 'payout', staff_id: 'A', metrics: ['manual_payouts'] });
    const tourney = row({ type: 'cash_out', idempotency_key: 'tournament-payout:e1:1', notes: 'Tournament Payout: Pat (ID: e1) | Place 1' });
    const tourneyByNote = row({ type: 'cash_out', notes: '[MEMBER:m] Tournament Payout: Pat (ID: e1)' });
    const promo = row({ type: 'cash_out', notes: '[PROMO PAYOUT] High Hand' });
    for (const r of [tourney, tourneyByNote, promo]) {
      expect(isEntryOrPromotionPayout(r)).toBe(true);
      expect(rowEvents(r, CTX).events).toEqual([]);
    }
    // A voided cash-out is a void, not a payout.
    expect(rowEvents(voidOf(DAY, { type: 'cash_out' }), CTX).events.map((e) => e.kind)).toEqual(['void']);
  });
});

describe('baseline and thresholds', () => {
  it('median and nearest-rank p90', () => {
    expect(median([3, 1, 2, 4])).toBe(2.5);
    expect(percentile([0, 0, 0, 0, 0, 0, 0, 0, 0, 5], 90)).toBe(0);
    expect(percentile(Array.from({ length: 28 }, (_, i) => i), 90)).toBe(25);
    expect(judgeSpike(4, Array(28).fill(0), 4).flagged).toBe(true);
    expect(judgeSpike(3, Array(28).fill(0), 4).flagged).toBe(false);
  });

  it('one void on a quiet day never flags, even a large one by someone else', () => {
    const w = buildCageExceptionWatch([voidOf(DAY, { amount: 900, processed_by: 'B' })], { dayKey: DAY, ...CTX });
    expect(w.findings).toEqual([]);
    expect(w.staff[0]).toMatchObject({ staff_id: 'A', flagged: false });
    expect(w.staff[0].today.voids).toEqual({ count: 1, amount: 900 });
  });

  it('a spike over the person\'s own history and the floor flags, with an explainable finding', () => {
    const history = [voidOf(addDaysToKey(DAY, -3), { processed_by: 'B' }), voidOf(addDaysToKey(DAY, -10), { processed_by: 'B' })];
    const today = Array.from({ length: 5 }, () => voidOf(DAY, { processed_by: 'B', amount: 120 }));
    const w = buildCageExceptionWatch([...history, ...today], { dayKey: DAY, ...CTX, staffNames: { A: 'Alex' } });
    const count = w.findings.find((f) => f.metric === 'voids' && f.basis === 'count');
    expect(count).toMatchObject({ staff_id: 'A', staff_name: 'Alex', today: 5, baseline_median: 0, baseline_p90: 0, floor: METRIC_FLOORS.voids.count, reason_code: 'ABOVE_BASELINE' });
    expect(count.reason).toContain('Voids Count 5 Today');
    expect(count.row_ids).toHaveLength(5);
    expect(w.findings.find((f) => f.metric === 'voids' && f.basis === 'amount')).toMatchObject({ today: 600 });
    expect(w.rows.map((r) => r.id).sort()).toEqual(today.map((r) => r.id).sort());
    expect(w.rows[0]).toMatchObject({ voided_by_name: 'Alex', processed_by_name: 'Staff ID B' });
    expect(w.baseline).toEqual({ start_date: addDaysToKey(DAY, -BASELINE_DAYS), end_date: addDaysToKey(DAY, -1), days: BASELINE_DAYS });
  });

  it('a steady heavy voider is not flagged for a day only a little above their usual', () => {
    const rows = [];
    for (let d = 1; d <= BASELINE_DAYS; d += 1) for (let i = 0; i < 5; i += 1) rows.push(voidOf(addDaysToKey(DAY, -d), { processed_by: 'B', amount: 20, voided_at: at(addDaysToKey(DAY, -d), 20, 10) }));
    for (let i = 0; i < 7; i += 1) rows.push(voidOf(DAY, { processed_by: 'B', amount: 20, voided_at: at(DAY, 20, 10) }));
    expect(buildCageExceptionWatch(rows, { dayKey: DAY, ...CTX }).findings).toEqual([]);
    for (let i = 0; i < 4; i += 1) rows.push(voidOf(DAY, { processed_by: 'B', amount: 20, voided_at: at(DAY, 20, 10) }));
    const w = buildCageExceptionWatch(rows, { dayKey: DAY, ...CTX });
    expect(w.findings.map((f) => `${f.metric}:${f.basis}`)).toEqual(['voids:count', 'buy_in_voids:count']); // 11 > p90 5 and >= 2 x 5 (they are buy-ins)
  });

  it('always flags a void of one\'s own transaction at or over the limit; the venue may set its own limit', () => {
    const big = voidOf(DAY, { processed_by: 'A', amount: OWN_VOID_FLAG_AMOUNT, voided_at: at(DAY, 23) });
    const w = buildCageExceptionWatch([big], { dayKey: DAY, ...CTX });
    expect(w.findings).toEqual([expect.objectContaining({ metric: 'own_void_large', reason_code: 'OWN_VOID_OVER_LIMIT', today: 500, floor: 500, row_ids: [String(big.id)] })]);
    expect(buildCageExceptionWatch([{ ...big, amount: 499.99 }], { dayKey: DAY, ...CTX }).findings).toEqual([]);
    expect(buildCageExceptionWatch([{ ...big, amount: 200 }], { dayKey: DAY, ...CTX, ownVoidFlagAmount: '150' }).findings).toHaveLength(1);
    expect(buildCageExceptionWatch([big], { dayKey: DAY, ...CTX, ownVoidFlagAmount: 'abc' }).thresholds.own_void_flag_amount).toBe(500);
  });

  it('flags voids done after the business day ended once there are two', () => {
    const late = () => row({ created_at: at(addDaysToKey(DAY, -2), 20), voided_at: at(DAY, 21), voided_by: 'A', processed_by: 'B', amount: 150 });
    expect(buildCageExceptionWatch([late()], { dayKey: DAY, ...CTX }).findings).toEqual([]);
    const w = buildCageExceptionWatch([late(), late()], { dayKey: DAY, ...CTX });
    expect(w.findings.map((f) => `${f.metric}:${f.basis}`)).toEqual(expect.arrayContaining(['after_close_voids:count', 'after_close_voids:amount']));
  });

  it('is stable: the same rows in any order, with duplicates, give the same answer', () => {
    const rows = [...Array.from({ length: 4 }, () => voidOf(DAY, { processed_by: 'A', amount: 80 })),
      ...Array.from({ length: 4 }, () => voidOf(DAY, { voided_by: 'C', processed_by: 'C', amount: 90 }))];
    const a = buildCageExceptionWatch(rows, { dayKey: DAY, ...CTX });
    const b = buildCageExceptionWatch([...rows].reverse().concat(rows[0]), { dayKey: DAY, ...CTX });
    expect(b).toEqual(a);
    expect(() => buildCageExceptionWatch([], { dayKey: 'today', ...CTX })).toThrow(TypeError);
  });
});

function call(query, method = 'GET') {
  const res = { statusCode: 0, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  return handler({ method, query, headers: {}, socket: { remoteAddress: `10.0.${++seq % 250}.1` } }, res).then(() => res);
}

describe('GET /api/cashier/exception-watch', () => {
  let mem;
  beforeEach(() => {
    const today = Array.from({ length: 4 }, () => voidOf(DAY, { processed_by: 'A', voided_by: 'A', amount: 50 }));
    mem = createMemoryDb({
      commander_cash_transactions: [...today, voidOf(DAY, { venue_id: 8, processed_by: 'Z', voided_by: 'Z' })],
      commander_staff: [{ id: 'A', venue_id: 7, display_name: 'Alex' }],
      commander_venue_settings: [{ venue_id: 7 }],
    });
    boundary.client = mem.client;
    boundary.staff = { id: 'M', venue_id: 7, role: 'manager' };
  });

  it('answers a manager with the day\'s findings for their own venue only', async () => {
    const res = await call({ venue_id: '7', date: DAY });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.business_date).toBe(DAY);
    expect(res.body.data.findings.map((f) => `${f.staff_name}:${f.metric}:${f.basis}`)).toEqual(
      ['Alex:voids:count', 'Alex:own_voids:count', 'Alex:buy_in_voids:count', 'Alex:refunds:count']);
    expect(res.body.data.rows.every((r) => r.voided_by === 'A')).toBe(true);
    expect(res.headers['Cache-Control']).toBe('private, no-store');
  });

  it('refuses a cashier, another venue, a bad date, a future day and other methods', async () => {
    boundary.staff = { id: 'C', venue_id: 7, role: 'cashier' };
    expect((await call({ venue_id: '7', date: DAY })).statusCode).toBe(403);
    boundary.staff = { id: 'M', venue_id: 7, role: 'manager' };
    const other = await call({ venue_id: '8', date: DAY });
    expect(other.statusCode).toBe(403);
    expect(other.body.error.code).toBe('WRONG_VENUE');
    expect((await call({ venue_id: '7', date: '12/20/2026' })).statusCode).toBe(400);
    expect((await call({ venue_id: '7', date: '2099-01-01' })).statusCode).toBe(400);
    expect((await call({ venue_id: '7' }, 'POST')).statusCode).toBe(405);
  });

  it('a failed read answers 503, never an empty list', async () => {
    for (const table of ['commander_cash_transactions', 'commander_staff', 'commander_venue_settings']) {
      mem.failTables = { [table]: true };
      const res = await call({ venue_id: '7', date: DAY });
      expect(res.statusCode, table).toBe(503);
      expect(res.body).toEqual({ success: false, error: { code: 'READ_FAILED', message: expect.any(String) } });
    }
  });
});

describe('the nightly log helper', () => {
  it('lists the previous business day\'s flags and never throws when a read fails', async () => {
    const now = new Date(at('2026-12-21', 12));
    const db = createMemoryDb({
      commander_cash_transactions: Array.from({ length: 4 }, () => voidOf(DAY, { voided_by: 'A', processed_by: 'B' })),
      commander_staff: [], commander_venue_settings: [],
    });
    const out = await cageExceptionFlagsForLog(db.client, { now: now.getTime() });
    expect(out.ok).toBe(true);
    expect(out.venues_checked).toBe(1);
    expect(out.flags[0]).toMatchObject({ venue_id: 7, business_date: DAY, metric: 'voids', metric_name: 'Voids' });

    db.failTables = { commander_staff: true };
    const failed = await cageExceptionFlagsForLog(db.client, { now: now.getTime() });
    expect(failed).toMatchObject({ ok: false, flags: [], errors: [{ venue_id: 7 }] });
    db.failTables = { commander_cash_transactions: true };
    await expect(cageExceptionFlagsForLog(db.client, { now: now.getTime() })).resolves.toMatchObject({ ok: false });
  });
});

describe('source contracts', () => {
  const ui = read('src/components/commander/reports/CageExceptionsSection.jsx');
  const page = read('pages/commander/reports/daily-summary.js');

  it('Daily Summary mounts Cage Exceptions for managers only', () => {
    expect(page).toMatch(/hasRole\(staff, MANAGER_ROLES\) && \(\s*<CageExceptionsSection venueId=\{venueId\} date=\{requestedDate\}/);
    expect(page).toContain("import('../../../src/components/commander/reports/CageExceptionsSection')");
  });

  it('the section reads the route, keeps a failed read apart from "no exceptions", and uses satin parts', () => {
    expect(ui).toContain('/api/commander/cashier/exception-watch?');
    expect(ui).toMatch(/loadError \? \(/);
    expect(ui.indexOf('data-cage-exceptions-error')).toBeLessThan(ui.indexOf('data-cage-exceptions-empty'));
    expect(ui).toContain("from '../shared/Satin'");
    expect(ui).not.toMatch(/yellow|amber|gold|#F59E0B|#FBBF24|#EAB308|#FACC15|#FFD700/i);
  });

  it('is on the Spanish coverage list', () => {
    expect(read('scripts/staff-spanish-coverage.mjs')).toContain("'src/components/commander/reports/CageExceptionsSection.jsx'");
  });

  it('the event-cancellation reason it sets aside is the one the tournament route writes', () => {
    expect(read('pages/api/tournaments/[id].js')).toContain(`reason: '${EVENT_CANCEL_VOID_REASON}'`);
  });
});
