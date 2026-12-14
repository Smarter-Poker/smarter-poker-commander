/**
 * Route audit 2026-12-10 (CMD-B), tournament money. Recording a payout
 * (POST/PUT /api/tournaments/[id]/payout) and paying or voiding one at the
 * cage (POST /api/tournaments/[id]/entries/[entryId]/pay) answered any staff
 * session, a dealer's, brush's or security's included. They now answer the
 * roles whose screens send them: owner, manager, dual rate, floor (Tournament
 * Director pages) and cashier (TD Results).
 * Real handlers, real auth.js, in-memory database.
 * Pre-fix run: CMDB_PAYOUT / CMDB_PAY = path to the origin/main copy.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ withRateLimit: (handler) => handler, checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

vi.mock('../../src/lib/commander/twilio', () => ({ sendSMS: vi.fn(), isTwilioConfigured: () => false, sendSeatNotification: vi.fn() }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn(), isOneSignalConfigured: () => false }));
vi.mock('../../src/lib/commander/socialAutoPost', () => ({ publishVenueSocialEvent: vi.fn() }));
vi.mock('../../src/lib/commander/leagueStandings', () => ({ applyTournamentToLeagues: vi.fn() }));
vi.mock('../../src/lib/commander/taxEvents', async (original) => ({
  ...await original(), recordTournamentTaxEvent: vi.fn(async () => null),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));

const { default: payout } = await import(process.env.CMDB_PAYOUT || '../../pages/api/tournaments/[id]/payout.js');
const { default: pay } = await import(process.env.CMDB_PAY || '../../pages/api/tournaments/[id]/entries/[entryId]/pay.js');

const DEALER = staffRow('dealer-a', 12, 'dealer');
const BRUSH = staffRow('brush-a', 12, 'brush');
const SECURITY = staffRow('sec-a', 12, 'security');
const FLOOR = staffRow('floor-a', 12, 'floor');
const CASHIER = staffRow('cashier-a', 12, 'cashier');
const MANAGER = staffRow('mgr-a', 12, 'manager');

beforeEach(() => {
  resetWithExtras({
    commander_staff: [DEALER, BRUSH, SECURITY, FLOOR, CASHIER, MANAGER],
    // guaranteed_pool: lane CMD-C made recorded payouts answer to the prize pool; this file is about
    // roles, so the event carries a guarantee that covers the amounts used below.
    commander_tournaments: [{ id: 't-1', venue_id: 12, name: 'Friday 200', status: 'running', buyin_amount: 200, buyin_fee: 20, guaranteed_pool: 300000 }],
    commander_tournament_entries: [
      { id: 'e-1', tournament_id: 't-1', player_id: null, player_name: 'Pat Player', status: 'active', payout_amount: null },
      { id: 'e-2', tournament_id: 't-1', player_id: null, player_name: 'Sam Second', status: 'cashed', payout_amount: 500, payout_position: 2, finish_position: 2 },
    ],
    commander_cash_transactions: [],
    commander_tournament_points: [],
    commander_tournament_leaderboards: [],
    commander_notifications: [],
  });
});

const entry = (id) => harness.db.tables.commander_tournament_entries.find((e) => e.id === id);
const cash = () => harness.db.tables.commander_cash_transactions;

const record = async (row) => call(payout, {
  method: 'POST', query: { id: 't-1' }, headers: await staffHeader(row),
  body: { entry_id: 'e-1', place: 1, amount: 250000, send_slips: false },
});
const deal = async (row) => call(payout, {
  method: 'PUT', query: { id: 't-1' }, headers: await staffHeader(row),
  body: { deal_only: true, denomination: 1, payouts: [{ entry_id: 'e-1', position: 1, amount: 250000 }] },
});
const payPrize = async (row, body = {}) => call(pay, {
  method: 'POST', query: { id: 't-1', entryId: 'e-2' }, headers: await staffHeader(row), body,
});

describe('tournament payout and pay routes answer the roles of their screens', () => {
  it.each([[100,0],[0,10],[0,null]])('refuses freeroll seeding into an event priced at %s plus %s', async (buyin_amount,buyin_fee) => {
    const {default:seed} = await import('../../pages/api/freerolls/[id]/seed-tournament.js');
    harness.db.tables.commander_freerolls = [{id:'fr-1',venue_id:12,settings:{linked_tournament_id:'t-1'}}];
    Object.assign(harness.db.tables.commander_tournaments[0],{buyin_amount,buyin_fee});
    const res = await call(seed, {method:'POST',query:{id:'fr-1'},headers:await staffHeader(FLOOR),body:{}});
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('CAGE_REQUIRED');
    expect(harness.db.tables.commander_tournament_entries).toHaveLength(2);
  });

  for (const [label, row] of [['dealer', DEALER], ['brush', BRUSH], ['security', SECURITY]]) {
    it(`restricted: a ${label} session cannot record a payout amount`, async () => {
      const res = await record(row);
      expect(res.statusCode).toBe(403);
      expect(entry('e-1').payout_amount).toBe(null);
    });

    it(`restricted: a ${label} session cannot save a deal`, async () => {
      const res = await deal(row);
      expect(res.statusCode).toBe(403);
      expect(entry('e-1').payout_amount).toBe(null);
    });

    it(`restricted: a ${label} session cannot pay a prize out of the drawer`, async () => {
      const res = await payPrize(row);
      expect(res.statusCode).toBe(403);
      expect(cash()).toHaveLength(0);
      expect(entry('e-2').payout_status).toBeUndefined();
    });
  }

  it('holds unresolved chests and pays a finished mystery prize and bounty together only once', async () => {
    harness.db.tables.commander_tournaments[0].tournament_type = 'mystery_bounty';
    Object.assign(entry('e-2'), { status: 'eliminated', bounty_winnings: 50 });
    harness.db.tables.commander_chest_draws = [{ id: 'd', tournament_id: 't-1', winner: 'e-2', picked: null }];
    expect((await payPrize(CASHIER)).statusCode).toBe(409);
    harness.db.tables.commander_chest_draws[0].picked = 2;
    expect((await payPrize(CASHIER, { amount: 500 })).statusCode).toBe(409);
    expect(cash()).toHaveLength(0);
    expect((await payPrize(CASHIER)).statusCode).toBe(200);
    expect((await payPrize(CASHIER)).statusCode).toBe(409);
    expect(cash()).toHaveLength(1);
    expect(cash()[0].amount).toBe(550);
  });

  it('counts a bounty-only finish and a recorded second place once in closeout, payout flags and cage payments', async () => {
    const {default:closeout} = await import('../../pages/api/tournaments/[id]/closeout-pack.js');
    harness.db.tables.commander_tournaments[0].tournament_type = 'mystery_bounty';
    harness.db.tables.commander_chest_draws = [];
    Object.assign(entry('e-1'), {status:'eliminated', bounty_winnings:5500});
    Object.assign(entry('e-2'), {status:'cashed', bounty_winnings:4900});
    const options = {method:'GET', query:{id:'t-1'}, headers:await staffHeader(CASHIER)};
    const pack = await call(closeout, options);
    expect(pack.statusCode).toBe(200);
    expect(pack.body.data.financial_summary.total_paid).toBe(10900);
    expect(pack.body.data.w2g_log.map(r => r.gross_payout)).toEqual([5500,5400]);
    const payouts = await call(payout, options);
    expect(payouts.statusCode).toBe(200);
    expect(payouts.body.data.payouts.filter(e=>e.w2g_required).map(e=>e.cage_gross).sort()).toEqual([5400,5500]);
    expect((await payPrize(CASHIER)).statusCode).toBe(200);
    expect(cash()[0].amount).toBe(5400);
    expect(entry('e-2').payout_amount).toBe(500);
  });

  it('settles a mystery bounty without a ladder prize only after the winner finishes', async () => {
    harness.db.tables.commander_tournaments[0].tournament_type = 'mystery_bounty';
    harness.db.tables.commander_chest_draws = [];
    Object.assign(entry('e-2'), { status: 'active', payout_amount: 0, bounty_winnings: 50 });
    expect((await payPrize(CASHIER)).statusCode).toBe(409);
    expect(cash()).toHaveLength(0);
    entry('e-2').status = 'eliminated';
    expect((await payPrize(CASHIER)).statusCode).toBe(200);
    expect(cash()[0].amount).toBe(50);
  });

  it('restricted: a dealer session cannot void a prize payment', async () => {
    await payPrize(CASHIER);
    expect(cash()).toHaveLength(1);
    const res = await payPrize(DEALER, { action: 'void', reason: 'Mine Now' });
    expect(res.statusCode).toBe(403);
    expect(cash()[0].voided_at ?? null).toBe(null);
  });

  for (const [label, row] of [['floor', FLOOR], ['cashier', CASHIER], ['manager', MANAGER]]) {
    it(`allowed: a ${label} session records a payout`, async () => {
      const res = await record(row);
      expect(res.statusCode).toBe(200);
      expect(entry('e-1').payout_amount).toBe(250000);
    });

    it(`allowed: a ${label} session pays the recorded prize`, async () => {
      const res = await payPrize(row);
      expect(res.statusCode).toBe(200);
      expect(cash()).toHaveLength(1);
      expect(cash()[0].amount).toBe(500);
    });
  }

  it('allowed: any staff session still reads the payout table', async () => {
    const res = await call(payout, { method: 'GET', query: { id: 't-1' }, headers: await staffHeader(DEALER) });
    expect(res.statusCode).toBe(200);
  });
});
