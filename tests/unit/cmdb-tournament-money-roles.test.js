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
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

vi.mock('../../src/lib/commander/twilio', () => ({ sendSMS: vi.fn(), isTwilioConfigured: () => false, sendSeatNotification: vi.fn() }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn(), isOneSignalConfigured: () => false }));
vi.mock('../../src/lib/commander/socialAutoPost', () => ({ publishVenueSocialEvent: vi.fn() }));
vi.mock('../../src/lib/commander/leagueStandings', () => ({ applyTournamentToLeagues: vi.fn() }));
vi.mock('../../src/lib/commander/taxEvents', () => ({ recordTournamentTaxEvent: vi.fn(async () => null) }));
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

describe('Mystery Bounty cash settlement', () => {
  const openDraw = { id: 'draw-1', tournament_id: 't-1', winner_id: 'e-2', selected: null };
  beforeEach(() => {
    harness.db.tables.commander_tournaments[0].tournament_type = 'mystery_bounty';
    harness.db.tables.commander_mystery_chest_draws = [{ ...openDraw }];
  });

  it('blocks cashier payment until every earned chest is picked', async () => {
    harness.db.tables.commander_mystery_chest_draws.unshift({ ...openDraw, id: 'past', selected: 0 });
    const res = await payPrize(CASHIER);
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('MYSTERY_DRAW_PENDING');
    expect(cash()).toHaveLength(0);
    expect(entry('e-2').payout_status).toBeUndefined();
  });

  it('blocks even forced re-payment before voiding the prior cash row', async () => {
    cash().push({ id: 'old', venue_id: 12, tournament_id: 't-1', idempotency_key: 'tournament-payout:e-2',
      type: 'cash_out', amount: 500, payment_method: 'cash', voided_at: null });
    const res = await payPrize(MANAGER, { force: true });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('MYSTERY_DRAW_PENDING');
    expect(cash()).toHaveLength(1);
    expect(cash()[0].voided_at).toBeNull();
  });

  it('fails closed before any drawer mutation if the pending draw cannot be verified', async () => {
    harness.db.failTables.commander_mystery_chest_draws = true;
    expect((await payPrize(MANAGER)).statusCode).toBe(503);
    expect(cash()).toHaveLength(0);
  });

  it('allows this player to collect the posted prize and revealed bounty while other draws wait', async () => {
    harness.db.tables.commander_mystery_chest_draws = [
      { ...openDraw, selected: 0 },
      { ...openDraw, id: 'other-player', winner_id: 'e-1' },
      { ...openDraw, id: 'other-event', tournament_id: 't-2' },
    ];
    entry('e-2').bounty_winnings = 750;
    expect((await payPrize(CASHIER, { amount: 1250 })).statusCode).toBe(200);
    expect(cash()).toHaveLength(1);
    expect(cash()[0].amount).toBe(1250);
  });
});
