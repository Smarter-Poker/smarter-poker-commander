/**
 * Progressive jackpot money rows (2026-12-11, lane wt-jackpot). The real route
 * handlers on the in-memory database with the real auth.js:
 *  - Add Drop, the payout, an amount edit and a close each write one
 *    commander_jackpot_ledger row under progressive:<jackpot id>, in cents,
 *    with the pool's balance after the change.
 *  - A double-tapped drop is refused and writes nothing.
 *  - A ledger row that fails leaves the money change and says so.
 *  - The reserve pool panel and its route never show progressive rows.
 *  - The Promotions Ledger lists them with the jackpot's name and the report
 *    counts them, a payout's money once.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { installDeskPatch } from './helpers/cmdRpcHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/promotionTotals', () => ({ recomputePromotionTotals: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/socialAutoPost', () => ({ publishVenueSocialEvent: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: vi.fn(async () => 'America/Chicago'),
  fetchVenueBusinessContext: vi.fn(async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 })),
}));
vi.mock('../../src/lib/commander/bigWinTakeover', () => ({
  announceBigWin: vi.fn(async () => ({ sent: false })),
  readBigWinsEnabled: vi.fn(async () => true),
  BIG_WIN_SETTING_PATH: ['promotions', 'tv_big_wins'],
}));

const { default: promotions } = await import('../../pages/api/promotions/index.js');
const { default: ledger } = await import('../../pages/api/promotions/ledger.js');
const { default: jackpotLedger } = await import('../../pages/api/promotions/jackpot-ledger.js');
const { reservePoolEntries } = await import('../../src/components/commander/promotions/JackpotPoolLedgerPanel.jsx');

const VENUE = 12;
const MANAGER = staffRow('mgr-a', VENUE, 'manager');
const FLOOR = staffRow('floor-a', VENUE, 'floor');
const minutesAgo = (m) => new Date(Date.now() - m * 60000).toISOString();

function seed(extra = {}) {
  const db = resetWithExtras({
    commander_staff: [MANAGER, FLOOR],
    commander_venue_settings: [{ venue_id: VENUE, desk_customization: { dual_custody_promo_threshold: 0 }, updated_at: minutesAgo(1000) }],
    commander_promotions: [],
    commander_promotion_awards: [],
    commander_high_hands: [],
    commander_cash_transactions: [],
    commander_activity_log: [],
    commander_jackpot_ledger: [],
    commander_progressive_jackpots: [
      { id: 'jp', venue_id: VENUE, name: 'Bad Beat Jackpot', current_amount: 10000, seed_amount: 2000, status: 'active' },
    ],
    ...extra,
  });
  installDeskPatch(db);
  return db;
}

const jackpot = () => harness.db.tables.commander_progressive_jackpots.find((j) => j.id === 'jp');
const rows = () => harness.db.tables.commander_jackpot_ledger.filter((r) => r.pool_key === 'progressive:jp');
const post = async (body, who = MANAGER) => call(promotions, {
  method: 'POST',
  headers: await staffHeader(who),
  body: { resource: 'jackpot', venue_id: VENUE, jackpot_id: 'jp', ...body },
});

describe('a drop writes one ledger row', () => {
  beforeEach(() => seed());

  it('Add Drop writes one row with the cents and the balance after', async () => {
    const res = await post({ action: 'add_drop', drop_amount: 250, expected_amount: 10000 });
    expect(res.statusCode).toBe(200);
    expect(res.body.ledger_recorded).toBe(true);
    expect(res.body.ledger_warning).toBe(null);
    expect(jackpot().current_amount).toBe(10250);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      venue_id: VENUE, pool_key: 'progressive:jp', entry_type: 'drop',
      amount_cents: 25000, balance_after_cents: 1025000, created_by: 'manager mgr-a',
    });
  });

  it('a double-tapped drop is refused and writes no second row', async () => {
    const first = await post({ action: 'add_drop', drop_amount: 100, expected_amount: 10000 });
    const second = await post({ action: 'add_drop', drop_amount: 100, expected_amount: 10000 });
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(409);
    expect(second.body.code).toBe('JACKPOT_AMOUNT_CHANGED');
    expect(second.body.jackpot.current_amount).toBe(10100);
    expect(jackpot().current_amount).toBe(10100);
    expect(rows()).toHaveLength(1);
  });

  it('a drop from a caller that sends no expected amount still adds and writes its row', async () => {
    const res = await post({ action: 'add_drop', drop_amount: 12.34 });
    expect(res.statusCode).toBe(200);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ amount_cents: 1234, balance_after_cents: 1001234 });
  });

  it('a refused drop (closed pool, bad amount) writes nothing', async () => {
    const bad = await post({ action: 'add_drop', drop_amount: -5, expected_amount: 10000 });
    expect(bad.statusCode).toBe(400);
    jackpot().status = 'closed';
    const closed = await post({ action: 'add_drop', drop_amount: 100, expected_amount: 10000 });
    expect(closed.statusCode).toBe(409);
    expect(rows()).toHaveLength(0);
  });

  it('when the ledger row fails the drop stands and the answer says so', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    const realFrom = harness.db.client.from;
    harness.db.client.from = (name) => {
      const b = realFrom(name);
      if (name === 'commander_jackpot_ledger') b.insert = () => ({ select: () => ({ maybeSingle: async () => ({ data: null, error: { code: '500', message: 'boom' } }) }) });
      return b;
    };
    const res = await post({ action: 'add_drop', drop_amount: 500, expected_amount: 10000 });
    harness.db.client.from = realFrom;
    expect(res.statusCode).toBe(200);
    expect(jackpot().current_amount).toBe(10500);
    expect(res.body.ledger_recorded).toBe(false);
    expect(res.body.ledger_warning).toBe('Drop Saved; Ledger Entry Not Recorded');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('payout, amount edit and close rows', () => {
  beforeEach(() => seed());

  it('a payout writes one payout row with the split, and a reset row to the seed', async () => {
    const res = await post({ action: 'payout_jackpot', payout_amount: 10000, loser_pct: 50, winner_pct: 25, table_pct: 25, table_seats: 5, table_number: 4, loser_name: 'Ana' });
    expect(res.statusCode).toBe(200);
    expect(res.body.ledger_recorded).toBe(true);
    const [payout, reset] = rows();
    expect(payout).toMatchObject({ entry_type: 'payout', amount_cents: 1000000, balance_after_cents: 0 });
    expect(payout.notes).toContain('Loser $5,000 (50%)');
    expect(payout.notes).toMatch(/Cage Ref bbj:jp:\d+/);
    expect(reset).toMatchObject({ entry_type: 'reset', amount_cents: 200000, balance_after_cents: 200000 });
    expect(rows()).toHaveLength(2);
  });

  it('a partial payout that leaves the reset amount writes no reset row', async () => {
    const res = await post({ action: 'payout_jackpot', payout_amount: 8000, reset_amount: 2000 });
    expect(res.statusCode).toBe(200);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ entry_type: 'payout', amount_cents: 800000, balance_after_cents: 200000 });
  });

  it('an amount edit writes a signed adjust row; a name edit writes none', async () => {
    const res = await post({ action: 'update_jackpot', current_amount: 9000 });
    expect(res.statusCode).toBe(200);
    expect(rows()).toEqual([expect.objectContaining({ entry_type: 'adjust', amount_cents: -100000, balance_after_cents: 900000 })]);
    await post({ action: 'update_jackpot', name: 'Renamed' });
    expect(rows()).toHaveLength(1);
  });

  it('a close writes one zero row noting the balance left; a second close writes none', async () => {
    const first = await post({ action: 'update_jackpot', status: 'closed' });
    const again = await post({ action: 'update_jackpot', status: 'closed' });
    expect(first.statusCode).toBe(200);
    expect(again.statusCode).toBe(200);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ entry_type: 'close', amount_cents: 0, balance_after_cents: 1000000 });
    expect(rows()[0].notes).toBe('Pool Closed With $10,000 Left In It');
  });

  it('creating a pool with money in it writes a seed row', async () => {
    const res = await call(promotions, {
      method: 'POST', headers: await staffHeader(MANAGER),
      body: { resource: 'jackpot', venue_id: VENUE, action: 'create_jackpot', name: 'Second Pool', current_amount: 3000, seed_amount: 1000 },
    });
    expect(res.statusCode).toBe(201);
    const id = res.body.jackpot.id;
    expect(harness.db.tables.commander_jackpot_ledger.filter((r) => r.pool_key === `progressive:${id}`))
      .toEqual([expect.objectContaining({ entry_type: 'seed', amount_cents: 300000, balance_after_cents: 300000 })]);
  });
});

describe('the reserve pool panel never shows progressive rows', () => {
  it('reservePoolEntries keeps only the four reserve pools', () => {
    const list = reservePoolEntries([
      { id: 1, pool: 'primary_bbj', entry_type: 'drop' },
      { id: 2, pool: 'progressive:jp', entry_type: 'drop' },
      { id: 3, pool: 'splash_pot_pool', entry_type: 'payout' },
      null,
    ]);
    expect(list.map((e) => e.id)).toEqual([1, 3]);
    expect(reservePoolEntries(undefined)).toEqual([]);
  });

  it('the jackpot-ledger route reads only reserve rows', async () => {
    seed({
      commander_jackpot_ledger: [
        { id: 'r1', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 5000, balance_after_cents: 5000, created_by: 'M', created_at: minutesAgo(30) },
        { id: 'p1', venue_id: VENUE, pool_key: 'progressive:jp', entry_type: 'drop', amount_cents: 99900, balance_after_cents: 999900, created_by: 'M', created_at: minutesAgo(5) },
      ],
    });
    const res = await call(jackpotLedger, { method: 'GET', headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.body.data.pools).sort()).toEqual(['backup_bbj', 'high_hand_pool', 'primary_bbj', 'splash_pot_pool']);
    expect(res.body.data.pools.primary_bbj).toBe(50);
    expect(res.body.data.total_promo_funds).toBe(50);
    expect(res.body.data.entries.map((e) => e.id)).toEqual(['r1']);
  });
});

describe('the Promotions Ledger lists progressive rows', () => {
  it('lists the drop, payout and close with the jackpot name and counts the payout once', async () => {
    seed();
    await post({ action: 'add_drop', drop_amount: 250, expected_amount: 10000 });
    await post({ action: 'payout_jackpot', payout_amount: 10250, reset_amount: 2000, loser_name: 'Ana' });
    // The database stamps created_at on the cage row.
    for (const t of harness.db.tables.commander_cash_transactions) t.created_at = t.created_at || new Date().toISOString();
    await post({ action: 'update_jackpot', status: 'closed' });

    const res = await call(ledger, { method: 'GET', headers: await staffHeader(FLOOR) });
    expect(res.statusCode).toBe(200);
    const progressive = res.body.data.rows.filter((r) => r.kind === 'progressive');
    expect(progressive.map((r) => r.event).sort()).toEqual(['Jackpot Closed', 'Jackpot Drop', 'Jackpot Payout', 'Jackpot Reset']);
    expect(progressive.every((r) => r.source === 'Jackpot: Bad Beat Jackpot')).toBe(true);
    expect(progressive.find((r) => r.event === 'Jackpot Drop').amount).toBe(250);
    expect(progressive.find((r) => r.event === 'Jackpot Payout').note).not.toContain('Cage Ref');
    const report = res.body.data.report;
    expect(report.jackpot_drops).toBe(250);
    expect(report.jackpot_drops_progressive).toBe(250);
    expect(report.jackpot_paid_out).toBe(10250);
    expect(report.jackpot_paid_without_cage_row).toBe(0);
    expect(report.jackpot_adjustments).toBe(2000);
    expect(typeof report.progressive_itemized_since).toBe('string');
  });

  it('a payout whose cage row was never written is counted from its ledger row', async () => {
    const now = new Date().toISOString();
    seed({
      commander_jackpot_ledger: [
        { id: 'x1', venue_id: VENUE, pool_key: 'progressive:jp', entry_type: 'payout', amount_cents: 400000, balance_after_cents: 0, notes: 'Split | Cage Ref bbj:jp:1', created_by: 'M', created_at: now },
      ],
    });
    const res = await call(ledger, { method: 'GET', headers: await staffHeader(FLOOR) });
    expect(res.body.data.report.jackpot_paid_out).toBe(4000);
    expect(res.body.data.report.jackpot_paid_without_cage_row).toBe(4000);
  });

  it('a payout split into one cage row per recipient is counted once; a share with no cage row counts from the ledger', async () => {
    const now = new Date().toISOString();
    const cageRow = (part, amount) => ({ id: `c-${part}`, venue_id: VENUE, type: 'cash_out', payment_method: 'cash', amount, notes: '[PROMO PAYOUT] Bad Beat Jackpot', idempotency_key: `promo-payout:bbj:jp:7:${part}`, created_at: now });
    seed({
      commander_jackpot_ledger: [
        { id: 'p7', venue_id: VENUE, pool_key: 'progressive:jp', entry_type: 'payout', amount_cents: 400000, balance_after_cents: 0, notes: 'Split | Cage Ref bbj:jp:7', created_by: 'M', created_at: now },
      ],
      commander_cash_transactions: [cageRow('loser', 2000), cageRow('winner', 1000), cageRow('table', 1000)],
    });
    const all = await call(ledger, { method: 'GET', headers: await staffHeader(FLOOR) });
    expect(all.body.data.report.jackpot_paid_without_cage_row).toBe(0);
    expect(all.body.data.report.jackpot_paid_out).toBe(4000);
    // The table share's row never made it: only that share counts from the ledger.
    seed({
      commander_jackpot_ledger: [
        { id: 'p7', venue_id: VENUE, pool_key: 'progressive:jp', entry_type: 'payout', amount_cents: 400000, balance_after_cents: 0, notes: 'Split | Cage Ref bbj:jp:7', created_by: 'M', created_at: now },
      ],
      commander_cash_transactions: [cageRow('loser', 2000), cageRow('winner', 1000)],
    });
    const part = await call(ledger, { method: 'GET', headers: await staffHeader(FLOOR) });
    expect(part.body.data.report.jackpot_paid_without_cage_row).toBe(1000);
    expect(part.body.data.report.jackpot_paid_out).toBe(4000);
  });

  it('says from which day drops are itemized: the first row ever, else today', async () => {
    seed({
      commander_jackpot_ledger: [
        { id: 'old', venue_id: VENUE, pool_key: 'progressive:jp', entry_type: 'drop', amount_cents: 100, balance_after_cents: 100, created_by: 'M', created_at: '2026-12-11T20:00:00.000Z' },
        { id: 'res', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 100, balance_after_cents: 100, created_by: 'M', created_at: '2026-11-01T20:00:00.000Z' },
      ],
    });
    const res = await call(ledger, { method: 'GET', query: { from: '2026-12-01', to: '2026-12-11' }, headers: await staffHeader(FLOOR) });
    expect(res.body.data.report.progressive_itemized_since).toBe('2026-12-11');
    seed();
    const none = await call(ledger, { method: 'GET', headers: await staffHeader(FLOOR) });
    expect(none.body.data.report.progressive_itemized_since).toBe(none.body.data.from);
  });
});
