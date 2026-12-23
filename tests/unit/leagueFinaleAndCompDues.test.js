/**
 * League season actions the database refused (2026-12-23), found by reading
 * the routes the floor audit had not covered. Real handler, in-memory
 * database enforcing the live CHECK constraints.
 *  - Launching the finale stored the game ("NLH") as the tournament type and
 *    queued vouchers under a print job type that does not exist.
 *  - A comp-dues payment that stopped part way refunded the balance but left
 *    its ledger entry, and every retry then failed on that entry's key.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { enforceChecks } from './helpers/enforceChecks';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/leagueBoard', async (original) => ({
  ...(await original()),
  loadLeagueBoard: async () => ({
    summary: { prize_pool: 500 },
    standings: [
      { rank: 1, player_key: 'n:ada', player_name: 'Ada', points: 90, qualified: true, championship_chips: 25000 },
      { rank: 2, player_key: 'n:bob', player_name: 'Bob', points: 70, qualified: true, championship_chips: 22000 },
      { rank: 3, player_key: 'n:cy', player_name: 'Cy', points: 10, qualified: false },
    ],
  }),
}));

const season = (await import('../../pages/api/leagues/[id]/season.js')).default;
const OWNER = staffRow('5a0f3f0e-6c1a-4a53-9a51-0f6f8a1c2b01', 12, 'owner');
const LEAGUE = '11111111-1111-4111-8111-111111111101';
const MEMBER = '22222222-2222-4222-8222-222222222201';
const act = async (body) => call(season, { method: 'POST', query: { id: LEAGUE }, headers: await staffHeader(OWNER), body });
const table = (name) => harness.db.tables[name] || [];

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  harness.reset({
    commander_staff: [OWNER],
    poker_venues: [{ id: 12, name: 'Room Twelve', timezone: 'America/New_York' }],
    commander_leagues: [{ id: LEAGUE, venue_id: 12, venues: [12], name: 'Thursday League', season: 'Q4', status: 'active', scoring_system: { version: 2, game_variant: 'PLO', season_dues: 50 } }],
    commander_members: [{ id: MEMBER, venue_id: 12, user_id: null, first_name: 'Ada', last_name: 'L', comp_balance: 60, comp_lifetime_redeemed: 0 }],
    commander_member_comp_log: [], commander_league_memberships: [], commander_tournaments: [], commander_tournament_entries: [],
    commander_print_jobs: [], commander_league_audit_log: [], commander_self_exclusions: [],
  });
  enforceChecks(harness.db);
});

it('launches the finale and queues a voucher for every qualifier', async () => {
  const res = await act({ action: 'launch_toc_finale' });
  expect(res.body).toMatchObject({ success: true, data: { registered_count: 2, print_jobs_queued: 2 } });
  expect(table('commander_tournaments')[0]).toMatchObject({ tournament_type: 'freezeout', variant: 'PLO', status: 'scheduled' });
  expect(table('commander_print_jobs')).toHaveLength(2);
  expect(table('commander_print_jobs')[0].payload.receipts[0]).toMatchObject({ receipt_kind: 'cashier_receipt', total: 'Starting Chips 25,000' });
});

describe('dues paid from comps', () => {
  const pay = () => act({ action: 'pay_dues_comp', member_id: MEMBER });

  it('takes the comps once and marks the player paid', async () => {
    const res = await pay();
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ balance_before: 60, balance_after: 10 });
    expect(table('commander_members')[0].comp_balance).toBe(10);
    expect(table('commander_league_memberships')[0]).toMatchObject({ dues_paid: true, dues_receipt_ref: res.body.data.receipt_ref });
    expect((await pay()).statusCode).toBe(409);
  });

  it('a payment that stopped before the roster was marked is finished by the retry, not charged again', async () => {
    harness.db.uniqueKeys = { commander_member_comp_log: ['idempotency_key'] };
    const from = harness.db.client.from;
    harness.db.client.from = (name) => {
      const b = from(name);
      if (name === 'commander_league_memberships') b.upsert = () => Promise.resolve({ data: null, error: { message: 'connection lost' } });
      return b;
    };
    expect((await pay()).statusCode).toBe(500);
    harness.db.client.from = from;
    const receipt = table('commander_member_comp_log')[0].notes;
    const res = await pay();
    expect(res.statusCode).toBe(200);
    expect(res.body.data.receipt_ref).toBe(receipt);
    expect(table('commander_member_comp_log')).toHaveLength(1);
    expect(table('commander_members')[0]).toMatchObject({ comp_balance: 10, comp_lifetime_redeemed: 50 });
    expect(table('commander_league_memberships')[0].dues_paid).toBe(true);
  });

  it('a voided payment is never taken for a finished one', async () => {
    harness.db.tables.commander_member_comp_log = [
      { id: 'log-1', venue_id: 12, member_id: MEMBER, type: 'redeem', amount: -50, idempotency_key: `league_dues:${LEAGUE}:${MEMBER}`, notes: 'COMP-DUES-1' },
      { id: 'log-2', venue_id: 12, member_id: MEMBER, type: 'void', amount: 50, notes: 'VOID-REF:log-1 | Entered In Error' },
    ];
    const res = await pay();
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('DUES_VOIDED');
    expect(table('commander_league_memberships')).toHaveLength(0);
  });
});
