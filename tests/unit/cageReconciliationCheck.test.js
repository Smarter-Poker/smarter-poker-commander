/**
 * Nightly cage reconciliation (src/lib/commander/cageReconciliationCheck.js,
 * 2026-12-18). The Close Day and Z report legs run the real screen code
 * (computeDayMoneySummary, computeCageReconciliation, buildCageZReport) over
 * the in-memory database; expected figures below are worked out by hand.
 */
import { describe, it, expect } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';
import {
  compareDrawerFigures, rawLedgerDrawer, runCageReconciliation, TOLERANCE_CENTS,
  compareMemberTitle31, rawMemberTitle31Cash, title31MembersOfDay,
} from '../../src/lib/commander/cageReconciliationCheck';
import { classifyCashTxType, summarizeCashierDay } from '../../pages/api/cashier';
import {
  TITLE31_ROW_COLUMNS, MEMBER_HISTORY_LIMIT, aggregateAsOnePlayer, resolveLinkedMembers, title31OwnerOf,
} from '../../pages/api/cashier/title31';

/** The cashier's Title 31 member code, as pages/api/internal/cage-reconciliation.js hands it in. */
const TITLE31 = {
  columns: TITLE31_ROW_COLUMNS, resolveLinkedMembers, ownerOf: title31OwnerOf, aggregate: aggregateAsOnePlayer, historyLimit: MEMBER_HISTORY_LIMIT,
};

const NOW = Date.parse('2026-12-18T11:10:00Z'); // 05:10 in Chicago
const DAY = '2026-12-17';
const AT = '2026-12-17T20:00:00Z'; // inside 2026-12-17 Chicago
const ctx = async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 });

let nextId = 1;
const tx = (venue_id, type, amount, extra = {}) => ({
  id: nextId++, venue_id, type, amount, payment_method: 'cash', notes: '', voided_at: null, created_at: AT, ...extra,
});

function dbFor(rows, banks = {}) {
  return createMemoryDb({
    commander_cash_transactions: rows,
    commander_venue_settings: Object.entries(banks).map(([venue_id, opening_bank]) => ({
      venue_id: Number(venue_id), room_open: false,
      desk_customization: { tc_config: { last_open_day: { business_date: DAY, opening_bank } } },
    })),
    commander_tournaments: [],
    commander_member_comp_log: [],
    commander_day_closes: [],
  });
}

const deps = (extra = {}) => ({ classify: classifyCashTxType, now: () => NOW, fetchVenueBusinessContext: ctx, title31: TITLE31, ...extra });

describe('compareDrawerFigures (pure)', () => {
  it('one cent is rounding: agrees', () => {
    expect(TOLERANCE_CENTS).toBe(1);
    const v = compareDrawerFigures({ cashier_summary: 100, close_day: 100.01, z_report: 100, raw_ledger: 100 });
    expect(v.agree).toBe(true);
  });

  it('two cents is a finding and names the leg that disagrees', () => {
    const v = compareDrawerFigures({ cashier_summary: 100.02, close_day: 100, z_report: 100, raw_ledger: 100 });
    expect(v.agree).toBe(false);
    expect(v.disagreeing).toEqual(['cashier_summary']);
    expect(v.spread).toBe(0.02);
  });

  it('the majority is the reference; with no majority the raw ledger is', () => {
    expect(compareDrawerFigures({ close_day: 500, z_report: 0, raw_ledger: 0 }).disagreeing).toEqual(['close_day']);
    const split = compareDrawerFigures({ close_day: 1, z_report: 2, raw_ledger: 3 });
    expect(split.reference).toBe('raw_ledger');
    expect(split.disagreeing).toEqual(['close_day', 'z_report']);
  });

  it('skips an absent leg and does not fail on a single leg', () => {
    expect(compareDrawerFigures({ close_day: 5, z_report: 5, raw_ledger: 5 }).compared).toEqual(['close_day', 'z_report', 'raw_ledger']);
    expect(compareDrawerFigures({ raw_ledger: 5 }).agree).toBe(true);
  });
});

describe('rawLedgerDrawer (pure)', () => {
  it('cash in plus, cash out and cash promo payouts minus, chips and voids ignored', () => {
    const rows = [
      tx(1, 'buy_in', 100), tx(1, 'add_on', 20.5), tx(1, 'time_purchase', 10), tx(1, 'membership', 50),
      tx(1, 'buy_in', 70, { payment_method: 'card' }),
      tx(1, 'cash_out', 40),
      tx(1, 'buy_in', 30, { notes: '[PROMO PAYOUT] High Hand' }),
      tx(1, 'buy_in', 999, { notes: '[CHIP FILL] T1' }),
      tx(1, 'buy_in', 60, { voided_at: '2026-12-17T21:00:00Z' }),
      tx(1, 'void', 60),
    ];
    // 500 + 100 + 20.50 + 10 + 50 - 40 - 30 = 610.50
    expect(rawLedgerDrawer(rows, 500, classifyCashTxType)).toBe(610.5);
  });
});

describe('runCageReconciliation', () => {
  it('agreeing screens: ok, and the cashier leg is reported unavailable until its builder is exported', async () => {
    const rows = [tx(7, 'buy_in', 100), tx(7, 'cash_out', 40), tx(7, 'buy_in', 30, { notes: '[PROMO PAYOUT] Bad Beat' }), tx(7, 'buy_in', 25, { voided_at: AT })];
    const db = dbFor(rows, { 7: 500 });
    const r = await runCageReconciliation(db.client, deps());
    expect(r).toMatchObject({ ok: true, venues_seen: 1, checked: 1, findings: [], errors: [] });
    expect(r.legs_unavailable).toHaveProperty('cashier_summary');
  });

  it('runs the cashier leg as bank + net flow when a summary builder is supplied', async () => {
    const db = dbFor([tx(7, 'buy_in', 100)], { 7: 500 });
    const cashierSummary = (normalized) => ({ net_cash_flow: normalized.reduce((s, t) => s + Number(t.amount), 0) });
    const r = await runCageReconciliation(db.client, deps({ cashierSummary }));
    expect(r.ok).toBe(true);
    expect(r.legs_unavailable).toEqual({});
  });

  it('a screen that disagrees is a finding with venue, day, the four numbers and which disagree', async () => {
    const db = dbFor([tx(7, 'buy_in', 100), tx(8, 'buy_in', 10)], { 7: 500 });
    // The 2026-12-17 defect shape: a summary off from the ledger.
    const cashierSummary = () => ({ net_cash_flow: 95 });
    const r = await runCageReconciliation(db.client, deps({ cashierSummary }));
    expect(r.ok).toBe(false);
    expect(r.checked).toBe(2);
    const f = r.findings.find((x) => x.venue_id === 7);
    expect(f).toMatchObject({
      business_date: DAY,
      figures: { cashier_summary: 595, close_day: 600, z_report: 600, raw_ledger: 600 },
      disagreeing: ['cashier_summary'],
      opening_bank: 500,
    });
  });

  it('within one cent passes; two cents fails', async () => {
    const one = await runCageReconciliation(dbFor([tx(7, 'buy_in', 100)]).client, deps({ cashierSummary: () => ({ net_cash_flow: 100.01 }) }));
    expect(one.ok).toBe(true);
    const two = await runCageReconciliation(dbFor([tx(7, 'buy_in', 100)]).client, deps({ cashierSummary: () => ({ net_cash_flow: 100.02 }) }));
    expect(two.ok).toBe(false);
  });

  it('a venue whose figures cannot be read fails the run as an error', async () => {
    const db = dbFor([tx(7, 'buy_in', 100)]);
    db.failTables.commander_venue_settings = true;
    const r = await runCageReconciliation(db.client, deps());
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([expect.objectContaining({ venue_id: 7 })]);
  });

  it('activity only today is not yesterday: the venue is seen but not checked', async () => {
    const db = dbFor([tx(7, 'buy_in', 100, { created_at: '2026-12-18T10:00:00Z' })]);
    const r = await runCageReconciliation(db.client, deps());
    expect(r).toMatchObject({ ok: true, venues_seen: 1, checked: 0 });
  });

  it('refuses to run without the ledger classifier', async () => {
    await expect(runCageReconciliation(dbFor([]).client, { now: () => NOW })).rejects.toThrow(/classifier/);
  });
});

describe('the four screens agree on a real mixed day (2026-12-18)', () => {
  it('cashier summary, close day, Z report and raw ledger give one expected drawer', async () => {
    const rows = [
      tx(9, 'buy_in', 300),
      tx(9, 'time_purchase', 40),
      tx(9, 'membership', 25),
      tx(9, 'cash_out', 120),
      tx(9, 'cash_out', 75, { notes: '[PROMO PAYOUT] High Hand' }),
      tx(9, 'cash_out', 200, { notes: '[CHIP FILL] Table #2' }),
      tx(9, 'buy_in', 999, { voided_at: AT }),
      tx(9, 'buy_in', 60, { notes: '[MEMBER:aaaaaaaa-0000-4000-8000-000000000001] Tournament Rebuy: Ann (ID: bbbbbbbb-0000-4000-8000-000000000002)' }),
    ];
    const r = await runCageReconciliation(dbFor(rows, { 9: 1000 }).client, deps({ cashierSummary: summarizeCashierDay }));
    expect(r.legs_unavailable).toEqual({});
    expect(r.errors).toEqual([]);
    expect(r.findings).toEqual([]);
    expect(r.ok).toBe(true);
  });
});


describe('the cashier probe sandbox in the nightly check', () => {
  const SANDBOX = 3712;
  const operations = [
    ['buy_in', 11, {}], ['buy_in', 10, {}], ['cash_out', 10, {}], ['time_purchase', 10, {}], ['membership', 10, {}],
    // As production stores them: the type CHECK refuses chip_fill and table_credit.
    ['cash_out', 10, { payment_method: 'chips', notes: '[CHIP FILL] Table #1' }],
    ['add_on', 10, { payment_method: 'chips', notes: '[TABLE CREDIT] Table #1' }],
  ];
  const check = (rows) => runCageReconciliation(dbFor(rows, { 7: 500 }).client, deps({ cashierSummary: summarizeCashierDay }));

  it('a day of undone operations is zero on every leg, and never part of a real room', async () => {
    const undone = operations.flatMap(([type, amount, extra]) => [tx(SANDBOX, type, amount, { ...extra, voided_at: AT }), tx(SANDBOX, 'void', amount)]);
    const report = await check([...undone, tx(7, 'buy_in', 100)]);
    expect(report).toMatchObject({ ok: true, checked: 2, findings: [], errors: [], legs_unavailable: {} });
  });

  it('operations a killed run left live still agree on every leg', async () => {
    const report = await check(operations.map(([type, amount, extra]) => tx(SANDBOX, type, amount, extra)));
    expect(report).toMatchObject({ ok: true, checked: 1, findings: [] });
  });
});

/**
 * Title 31 by member (2026-12-22): the cashier's Title 31 member code
 * (pages/api/cashier/title31.js, real) against a raw sum of the rows tagged to
 * the member. Expected totals are worked out by hand.
 */
describe('Title 31 by member', () => {
  const ANN = 'aaaaaaaa-0000-4000-8000-000000000001';
  const BOB = 'bbbbbbbb-0000-4000-8000-000000000002';
  const SESSION = 'cccccccc-0000-4000-8000-000000000003';
  const tag = (id) => `[MEMBER:${id}]`;
  const withSessions = (rows, sessions = [], history = {}) => {
    const db = dbFor(rows, { 7: 500 });
    db.tables.commander_table_sessions = sessions;
    db.rpcHandlers.commander_member_cashier_history = ({ p_member }) => ({ data: (history[p_member] || []).map((id) => ({ id })), error: null });
    return db;
  };
  const check = (db, extra = {}) => runCageReconciliation(db.client, deps({ cashierSummary: summarizeCashierDay, ...extra }));

  it('pure: one cent apart agrees, two cents is a finding with the side and the direction', () => {
    expect(compareMemberTitle31({ cash_in: 100.01, cash_out: 0 }, { cash_in: 100, cash_out: 0 })).toBeNull();
    expect(compareMemberTitle31({ cash_in: 100.02, cash_out: 5 }, { cash_in: 100, cash_out: 7 })).toEqual({
      figures: { title31_cash_in: 100.02, raw_cash_in: 100, title31_cash_out: 5, raw_cash_out: 7 },
      disagreeing: ['title31_cash_in', 'title31_cash_out'],
      direction: { cash_in: 'title31_higher', cash_out: 'raw_higher' },
      spread: 2,
    });
    expect(compareMemberTitle31(null, { cash_in: 0, cash_out: 0 })).toBeNull();
  });

  it('pure: the raw leg sums only live cash rows tagged to the member, by stored type', () => {
    const rows = [
      tx(7, 'buy_in', 100, { notes: `${tag(ANN)} Tournament Rebuy: Ann (ID: x)` }),
      tx(7, 'membership', 25, { notes: `Membership ${tag(ANN)}` }),
      tx(7, 'cash_out', 40, { notes: tag(ANN) }),
      tx(7, 'buy_in', 70, { notes: tag(ANN), payment_method: 'card' }),
      tx(7, 'buy_in', 60, { notes: tag(ANN), voided_at: AT }),
      tx(7, 'buy_in', 10, { notes: tag(BOB) }),
      tx(7, 'buy_in', 10, { notes: '' }),
    ];
    expect(rawMemberTitle31Cash(rows, ANN)).toEqual({ cash_in: 125, cash_out: 40 });
    expect(rawMemberTitle31Cash(rows, ANN.toUpperCase())).toEqual({ cash_in: 125, cash_out: 40 });
    expect(title31MembersOfDay(rows, new Map([[1, SESSION.replace('c', 'd')], [2, 'linked'], [3, null]]))).toEqual([ANN, BOB, SESSION.replace('c', 'd')].sort());
  });

  it('tagged members agree: the run passes and says how many members it compared', async () => {
    const db = withSessions([
      tx(7, 'buy_in', 100, { notes: `${tag(ANN)} Tournament: Ann (ID: e1)` }), tx(7, 'cash_out', 40, { notes: `${tag(ANN)} Cash Out` }),
      tx(7, 'buy_in', 30, { notes: tag(BOB) }),
    ]);
    const r = await check(db);
    expect(r).toMatchObject({ ok: true, findings: [], errors: [], title31_members_compared: 2, legs_unavailable: {} });
  });

  it('member cash the Title 31 check counts but no tag carries is a finding: venue, day, member, both totals, direction', async () => {
    // A cash buy-in tied to Ann only by her table session: Title 31 counts it for her, her tagged rows do not.
    const db = withSessions([
      tx(7, 'buy_in', 100, { notes: tag(ANN) }),
      tx(7, 'buy_in', 60, { notes: 'Cash Game Buy-In', session_id: SESSION }),
    ], [{ id: SESSION, venue_id: 7, member_id: ANN }]);
    const r = await check(db);
    expect(r.ok).toBe(false);
    expect(r.findings).toEqual([{
      venue_id: 7, business_date: DAY, check: 'title31_by_member', reference: 'raw_ledger', member_id: ANN,
      figures: { title31_cash_in: 160, raw_cash_in: 100, title31_cash_out: 0, raw_cash_out: 0 },
      disagreeing: ['title31_cash_in'], direction: { cash_in: 'title31_higher' }, spread: 60,
    }]);
  });

  it('an untagged sale in the member\'s settlement history is a finding too', async () => {
    const sale = tx(7, 'membership', 25, { notes: 'Membership Sale' });
    const db = withSessions([tx(7, 'buy_in', 10, { notes: tag(ANN) }), sale], [], { [ANN]: [sale.id] });
    const r = await check(db);
    expect(r.findings).toEqual([expect.objectContaining({ member_id: ANN, figures: expect.objectContaining({ title31_cash_in: 35, raw_cash_in: 10 }) })]);
  });

  it('a settlement history that cannot be read fails the venue as an error, never a pass', async () => {
    const db = withSessions([tx(7, 'buy_in', 10, { notes: tag(ANN) })]);
    db.rpcHandlers.commander_member_cashier_history = () => ({ data: null, error: { message: 'history unavailable' } });
    const r = await check(db);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([expect.objectContaining({ venue_id: 7, error: expect.stringMatching(/history unavailable/) })]);
  });

  it('without the Title 31 reader the comparison is named as not run', async () => {
    const r = await check(withSessions([tx(7, 'buy_in', 10, { notes: tag(ANN) })]), { title31: undefined });
    expect(r.legs_unavailable).toEqual({ title31_by_member: 'no Title 31 reader was given' });
  });
});
