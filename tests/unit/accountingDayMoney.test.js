/**
 * Round 3 lane 8 (2026-12-11): the money half of GET /api/close-day moved to
 * src/lib/commander/dayMoneySummary.js so the posted journal and Close Day read
 * one figure. LEGACY below is what the pre-move listCloses returned for the
 * fixture day (captured by running the previous close-day.js on it); the
 * route and the extracted function must both still return exactly that.
 * journalSummaryFromDayMoney must reproduce the mapping exports.js used.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { moneyDaySeed, VENUE } from './helpers/accountingFixture';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { default: closeDay } = await import('../../pages/api/close-day.js');
const { computeDayMoneySummary } = await import('../../src/lib/commander/dayMoneySummary.js');
const { businessDateKey } = await import('../../src/lib/commander/businessDate.js');
const {
  journalSummaryFromDayMoney, buildAccountingJournalLines, journalTotalsCents, DEFAULT_ACCOUNTS,
} = await import('../../src/lib/commander/accountingExport.js');
const { asArray, asObject, asNumber } = await import('../../src/lib/commander/apiShape.js');

const LEGACY = {
  room_open: true,
  cage: {
    total_buy_ins: 1068.25, buy_ins_only: 900.25, total_cash_outs: 650.1, buy_in_count: 5, cash_out_count: 1,
    total_time_sales: 48, total_memberships: 120, total_chip_fills: 0, total_table_credits: 0, net_drop: 418.15,
    total_promo_payouts: 0, promo_payout_count: 0, promo_payout_cash: 0, opening_bank: 2000, void_count: 1,
    void_total: 999, expected_cash_drawer: 1997.9, cash_in: 648, card_in: 420.25, other_in: 0, cash_out_cash: 650.1,
    opening_bank_recorded: true,
  },
  revenue: {
    time_revenue: 48, membership_revenue: 120, tournament_fees: 40, tournament_buyins: 350, tournament_entries: 2,
    tournaments_run: 1, comps_awarded: 26, total_revenue: 208,
  },
};

/** The summaryObj mapping exports.js handleAccountingExport used before the move, verbatim. */
function legacyExportsMapping(payload, venueName) {
  const liveSummary = asObject(payload.summary);
  const cage = asObject(liveSummary.cage);
  const revenue = asObject(liveSummary.revenue);
  const latestClose = asArray(payload.closes)[0] || null;
  const latestTotals = asObject(latestClose?.totals);
  const dateKey = payload.today_key;
  return {
    date: dateKey,
    venue_name: venueName,
    time_revenue: asNumber(revenue.time_revenue ?? cage.total_time_sales, 0),
    membership_revenue: asNumber(revenue.membership_revenue ?? cage.total_memberships, 0),
    tournament_fees: asNumber(revenue.tournament_fees, 0),
    comps_redeemed: asNumber(revenue.comps_awarded, 0),
    cage_variance: latestClose?.close_date === dateKey ? asNumber(latestTotals.cash_variance, 0) : 0,
    total_cash_in: cage.buy_ins_only !== undefined && cage.buy_ins_only !== null
      ? asNumber(cage.buy_ins_only, 0)
      : Math.max(0, asNumber(cage.total_buy_ins, 0) - asNumber(revenue.time_revenue ?? cage.total_time_sales, 0) - asNumber(revenue.membership_revenue ?? cage.total_memberships, 0)),
    total_cash_out: asNumber(cage.total_cash_outs, 0),
  };
}

const MANAGER = staffRow('mgr-a', VENUE, 'manager');
let today;

beforeEach(() => {
  today = businessDateKey(new Date(), 'America/Chicago', 0);
  harness.reset({ ...moneyDaySeed(today), commander_staff: [MANAGER] });
});

describe('the extracted day money summary', () => {
  it('GET /api/close-day?include_summary=1 still returns the pre-move figures', async () => {
    const res = await call(closeDay, { method: 'GET', query: { venue_id: VENUE, include_summary: '1' }, headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(200);
    const { cage, revenue, room_open, readiness } = res.body.data.summary;
    expect({ room_open, cage, revenue }).toEqual(LEGACY);
    expect(readiness).toEqual(expect.objectContaining({ clocked_in_staff: [], open_floor_calls: [], pending_handoffs: [] }));
  });

  it('computeDayMoneySummary returns exactly the same for that day', async () => {
    const money = await computeDayMoneySummary(harness.client(), VENUE, today, { timeZone: 'America/Chicago', rolloverHour: 0 });
    expect(money).toEqual(LEGACY);
  });

  it('a failed read throws instead of returning zeros', async () => {
    harness.db.failTables.commander_member_comp_log = true;
    await expect(computeDayMoneySummary(harness.client(), VENUE, today, { timeZone: 'America/Chicago', rolloverHour: 0 })).rejects.toBeTruthy();
  });

  it('another day reads only that day', async () => {
    const money = await computeDayMoneySummary(harness.client(), VENUE, '2020-01-01', { timeZone: 'America/Chicago', rolloverHour: 0 });
    expect(money.cage.total_buy_ins).toBe(0);
    expect(money.revenue.tournament_fees).toBe(0);
    expect(money.revenue.comps_awarded).toBe(0);
  });
});

describe('journalSummaryFromDayMoney reproduces the Exports page mapping', () => {
  const cases = [
    ['the fixture day, not closed', { today_key: '2026-12-11', closes: [], summary: LEGACY }],
    ['closed today with a variance', { today_key: '2026-12-11', closes: [{ close_date: '2026-12-11', totals: { cash_variance: -12.5 } }], summary: LEGACY }],
    ['older cage shape without buy_ins_only', { today_key: '2026-12-11', closes: [], summary: { cage: { total_buy_ins: 1000, total_time_sales: 40, total_memberships: 60, total_cash_outs: 300 }, revenue: { tournament_fees: 15, comps_awarded: 4 } } }],
    ['junk', { today_key: '2026-12-11', closes: [], summary: { cage: null, revenue: 'x' } }],
  ];
  it.each(cases)('%s', (_label, payload) => {
    const latest = payload.closes[0];
    const mine = journalSummaryFromDayMoney(payload.summary, {
      dateKey: payload.today_key,
      venueName: 'Club Twelve',
      cashVariance: latest?.close_date === payload.today_key ? asNumber(latest.totals.cash_variance, 0) : 0,
    });
    expect(mine).toEqual(legacyExportsMapping(payload, 'Club Twelve'));
  });

  it('the fixture day journal balances to the cent and names its accounts', () => {
    const lines = buildAccountingJournalLines(journalSummaryFromDayMoney(LEGACY, { dateKey: today, venueName: 'Club Twelve' }), { date: today });
    const { debitCents, creditCents } = journalTotalsCents(lines);
    expect(debitCents).toBe(creditCents);
    expect(debitCents).toBeGreaterThan(0);
    for (const l of lines) expect(Object.keys(DEFAULT_ACCOUNTS)).toContain(l.account_key);
  });

  it('promotions tie-out maps GL 2300 jackpot drops and GL 5150 promo payouts balanced to the exact cent', () => {
    const withPromos = {
      ...LEGACY,
      promotions: {
        jackpot_drops_total: 612.37,
        total_promo_payouts: 405.89,
      },
    };
    const summary = journalSummaryFromDayMoney(withPromos, { dateKey: today, venueName: 'Club Twelve' });
    expect(summary.jackpot_drops).toBe(612.37);
    expect(summary.promo_payouts).toBe(405.89);
    const lines = buildAccountingJournalLines(summary, { date: today });
    const { debitCents, creditCents } = journalTotalsCents(lines);
    expect(debitCents).toBe(creditCents);
    const gl2300 = lines.find((l) => l.account_code === '2300');
    const gl5150 = lines.find((l) => l.account_code === '5150');
    expect(gl2300).toMatchObject({ account_key: 'promoFundLiability', debit: 0, credit: 612.37 });
    expect(gl5150).toMatchObject({ account_key: 'promoPayoutExpense', debit: 405.89, credit: 0 });
  });
});

describe('the Exports page uses the shared mapping', () => {
  it('exports.js builds its CSV summary through journalSummaryFromDayMoney', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync('pages/commander/exports.js', 'utf8');
    expect(src).toMatch(/journalSummaryFromDayMoney\(asObject\(payload\.summary\)/);
    expect(src).not.toMatch(/total_cash_in:/);
  });
});
