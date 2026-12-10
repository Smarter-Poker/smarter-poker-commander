/**
 * Route audit 2026-12-10 (CMD-C). Recorded tournament payouts had no ceiling
 * against the prize pool: POST and PUT /api/tournaments/[id]/payout wrote any
 * amounts the request named (50,000 against a 2,000 pool), and the pay route
 * then pays up to the recorded amount from the drawer.
 * A write that would take the recorded total above the pool the tournament
 * computes is now refused. The ceiling keeps the room's own rules: the
 * guarantee (an overlay stays payable), a manager's Actual Prize Pool,
 * and the tournament's own payout table (underfunded satellite seats).
 * Real handler, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/twilio', () => ({ sendSMS: vi.fn(), isTwilioConfigured: () => false }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn(), isOneSignalConfigured: () => false }));
vi.mock('../../src/lib/commander/socialAutoPost', () => ({ publishVenueSocialEvent: vi.fn() }));
vi.mock('../../src/lib/commander/leagueStandings', () => ({ applyTournamentToLeagues: vi.fn() }));
vi.mock('../../src/lib/commander/taxEvents', () => ({ recordTournamentTaxEvent: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));

const { default: payout } = await import('../../pages/api/tournaments/[id]/payout.js');

const FLOOR = staffRow('floor-a', 12, 'floor');

// Ten 200 entries: 2,000 collected.
const field = (extra = {}) => Array.from({ length: 10 }, (_, i) => ({
  id: `e-${i + 1}`, tournament_id: 't-1', player_id: null, player_name: `Player ${i + 1}`,
  status: 'active', rebuy_count: 0, addon_taken: false, payout_amount: null, ...extra,
}));

function seed(tournament = {}, entries = field()) {
  return resetWithExtras({
    commander_staff: [FLOOR],
    commander_tournaments: [{
      id: 't-1', venue_id: 12, name: 'Friday 200', status: 'running', tournament_type: 'freezeout',
      buyin_amount: 200, buyin_fee: 20, rebuy_amount: 0, addon_amount: 0, guaranteed_pool: 0,
      actual_prizepool: 0, payout_structure: [], settings: {}, ...tournament,
    }],
    commander_tournament_entries: entries,
    commander_tournament_points: [],
    commander_tournament_leaderboards: [],
    commander_notifications: [],
  });
}

beforeEach(() => { seed(); });

const entry = (id) => harness.db.tables.commander_tournament_entries.find((e) => e.id === id);
const record = async (entryId, place, amount) => call(payout, {
  method: 'POST', query: { id: 't-1' }, headers: await staffHeader(FLOOR),
  body: { entry_id: entryId, place, amount, send_slips: false },
});
const bulk = async (payouts, extra = {}) => call(payout, {
  method: 'PUT', query: { id: 't-1' }, headers: await staffHeader(FLOOR),
  body: { deal_only: true, denomination: 1, payouts, send_slips: false, ...extra },
});

describe('recorded payouts cannot exceed the prize pool the tournament computes', () => {
  it('restricted: one payout of 50,000 against a 2,000 pool is refused and nothing is written', async () => {
    const res = await record('e-1', 1, 50000);
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('PAYOUTS_EXCEED_PRIZE_POOL');
    expect(entry('e-1').payout_amount).toBeNull();
    expect(entry('e-1').status).toBe('active');
  });

  it('restricted: a payout that fits by itself but takes the total over the pool is refused', async () => {
    entry('e-2').payout_amount = 1500;
    const res = await record('e-1', 1, 600);
    expect(res.statusCode).toBe(400);
    expect(entry('e-1').payout_amount).toBeNull();
  });

  it('restricted: a deal that totals more than the pool is refused whole', async () => {
    const res = await bulk([
      { entry_id: 'e-1', position: 1, amount: 30000 },
      { entry_id: 'e-2', position: 2, amount: 20000 },
    ]);
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('PAYOUTS_EXCEED_PRIZE_POOL');
    expect(entry('e-1').payout_amount).toBeNull();
    expect(entry('e-2').payout_amount).toBeNull();
    expect(harness.db.tables.commander_tournaments[0].final_payouts).toBeUndefined();
  });

  it('restricted: final payouts above the pool are refused, so the pool figure cannot be rewritten by the request', async () => {
    const res = await bulk([{ entry_id: 'e-1', position: 1, amount: 250000 }], { deal_only: false });
    expect(res.statusCode).toBe(400);
    expect(Number(harness.db.tables.commander_tournaments[0].actual_prizepool)).toBe(0);
  });

  it('restricted: a pool that cannot be read refuses the payout', async () => {
    harness.db.failTables.commander_tournament_entries = true;
    const res = await record('e-1', 1, 100);
    expect(res.statusCode).toBe(503);
    harness.db.failTables.commander_tournament_entries = false;
    expect(entry('e-1').payout_amount).toBeNull();
  });

  it('allowed: payouts that add up to the pool are recorded', async () => {
    expect((await record('e-1', 1, 1200)).statusCode).toBe(200);
    expect((await record('e-2', 2, 800)).statusCode).toBe(200);
    expect(entry('e-1').payout_amount).toBe(1200);
    expect(entry('e-2').payout_amount).toBe(800);
  });

  it('allowed: a guarantee above what was collected stays payable (overlay)', async () => {
    seed({ guaranteed_pool: 5000 });
    const res = await record('e-1', 1, 5000);
    expect(res.statusCode).toBe(200);
    expect(entry('e-1').payout_amount).toBe(5000);
  });

  it('allowed: a manager\'s Actual Prize Pool is the pool', async () => {
    seed({ actual_prizepool: 9000 });
    expect((await record('e-1', 1, 9000)).statusCode).toBe(200);
  });

  it('allowed: underfunded satellite seats the room has promised stay payable', async () => {
    seed({ tournament_type: 'satellite', settings: { satellite: { seat_value: 1100, seats_awarded: 3 } } });
    const res = await bulk([
      { entry_id: 'e-1', position: 1, amount: 1100 },
      { entry_id: 'e-2', position: 2, amount: 1100 },
      { entry_id: 'e-3', position: 3, amount: 1100 },
    ]);
    expect(res.statusCode).toBe(200);
    expect(entry('e-3').payout_amount).toBe(1100);
  });

  it('allowed: a deal within the pool is recorded', async () => {
    const res = await bulk([
      { entry_id: 'e-1', position: 1, amount: 1100 },
      { entry_id: 'e-2', position: 2, amount: 900 },
    ]);
    expect(res.statusCode).toBe(200);
    expect(entry('e-1').payout_amount).toBe(1100);
  });

  it('allowed: a correction downwards always goes through, even when the books are already over', async () => {
    entry('e-1').payout_amount = 40000;
    const res = await record('e-1', 1, 1000);
    expect(res.statusCode).toBe(200);
    expect(entry('e-1').payout_amount).toBe(1000);
  });
});
