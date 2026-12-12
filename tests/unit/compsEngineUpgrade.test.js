/**
 * Lane 2 Comps Engine & Kiosk Self-Service Upgrade Unit Suite
 *
 * Covers:
 *   1. Happy-hour timezone math, DST, overnight windows, multiplier precedence,
 *      Auto Rake-Back floor preservation, and /api/comps/rates validation
 *   2. Tournament rate comp calculation + idempotent awarding via register & entries
 *   3. Self-exclusion (member_id & linked user_id) and banned/suspended gates on /api/comps/redeem
 *   4. SQL SUM RPC fn_commander_comp_totals + graceful 42883 / PGRST202 fallback
 *   5. Inactivity comp expiry policy, aging report, deduplicated warnings, and idempotent expiry
 *   6. Kiosk self-service comp redemption (insufficient balance, replay idempotency,
 *      banned/excluded refusal, thermal voucher queued + HTML rendering)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { installCompLedger } from './helpers/cmdiHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({
  sendPushNotification: vi.fn(async () => ({})),
  isOneSignalConfigured: () => false,
}));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => null),
  logAudit: vi.fn(async () => null),
  AuditActions: {},
}));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const {
  hourlyRateComp,
  isInHappyHourWindow,
  rateMultiplier,
  tournamentRateComp,
  validateHappyHourWindows,
  formatHappyHourWindows,
  describeRate,
} = await import('../../src/lib/commander/compRateRules.js');
const {
  seatRateComps,
  chooseSeatAward,
  awardTournamentEntryComp,
} = await import('../../src/lib/commander/compRateEarning.js');
const {
  summarizeCompLiabilityAging,
  validateCompExpiryPolicy,
  readCompExpiryPolicy,
} = await import('../../src/lib/commander/compExpiry.js');
const { buildJobHtml } = await import('../../src/lib/commander/receiptTemplates.js');

const { default: ratesHandler } = await import('../../pages/api/comps/rates.js');
const { default: balancesHandler } = await import('../../pages/api/comps/balances.js');
const { default: redeemHandler } = await import('../../pages/api/comps/redeem.js');
const { default: expiryHandler } = await import('../../pages/api/comps/expiry.js');
const { default: kioskRedeemHandler } = await import('../../pages/api/comps/kiosk-redeem.js');
const { default: registerHandler } = await import('../../pages/api/tournaments/[id]/register.js');
const { default: entriesHandler } = await import('../../pages/api/tournaments/[id]/entries.js');

const CHI = 'America/Chicago';
const OWNER = staffRow('11111111-1111-4111-8111-111111111111', 12, 'owner', { display_name: 'Olivia Owner' });
const MANAGER = staffRow('22222222-2222-4222-8222-222222222222', 12, 'manager', { display_name: 'Morgan Manager' });
const FLOOR = staffRow('33333333-3333-4333-8333-333333333333', 12, 'floor', { display_name: 'Finley Floor' });
const CASHIER = staffRow('44444444-4444-4444-8444-444444444444', 12, 'cashier', { display_name: 'Casey Cashier' });

function baseRate(over = {}) {
  return {
    id: 'rate-hh-1',
    venue_id: 12,
    name: 'NLH 1/2',
    rate_type: 'hourly',
    comp_value: 1.5,
    per_unit: 1,
    unit_label: 'hr',
    min_stakes: '1/2',
    game_types: ['NLH'],
    min_session_hours: null,
    weekday_multiplier: 1,
    weekend_multiplier: 1.5,
    happy_hour_multiplier: 2,
    vip_multiplier: 1.75,
    settings: {
      happy_hour_windows: [{ days: [1, 2, 3, 4, 5], start_time: '14:00', end_time: '18:00' }],
    },
    is_active: true,
    is_default: true,
    created_at: '2026-01-01T00:00:00Z',
    ...over,
  };
}

describe('1. Happy-Hour Schedule Windows & Multiplier', () => {
  it('applies happy_hour_multiplier inside venue timezone window and explains it in reason', () => {
    // Wednesday 2026-12-09 15:00 CST = 21:00 UTC, 2 hours (15:00-17:00 CST)
    const out = hourlyRateComp([baseRate()], {
      minutes: 120,
      gameType: 'nlh',
      stakes: '1/2',
      startedAt: '2026-12-09T21:00:00.000Z',
      timeZone: CHI,
      memberTier: 'monthly',
    });
    expect(out.multiplier).toEqual({ value: 2, label: 'Happy Hour' });
    expect(out.amount).toBe(6);
    expect(out.reason).toBe('Hourly Rate: NLH 1/2 · 2 Hr × $1.50 × 2 Happy Hour');
  });

  it('does not apply happy hour outside window hours or on unconfigured weekend day', () => {
    // Wednesday 2026-12-09 10:00 CST = 16:00 UTC, 2 hours (10:00-12:00 CST)
    const morning = hourlyRateComp([baseRate()], {
      minutes: 120,
      gameType: 'nlh',
      stakes: '1/2',
      startedAt: '2026-12-09T16:00:00.000Z',
      timeZone: CHI,
      memberTier: 'monthly',
    });
    expect(morning.multiplier).toEqual({ value: 1, label: 'Weekday' });
    expect(morning.amount).toBe(3);

    // Saturday 2026-12-12 15:00 CST = 21:00 UTC (days only Mon-Fri)
    const saturday = hourlyRateComp([baseRate()], {
      minutes: 120,
      gameType: 'nlh',
      stakes: '1/2',
      startedAt: '2026-12-12T21:00:00.000Z',
      timeZone: CHI,
      memberTier: 'monthly',
    });
    expect(saturday.multiplier).toEqual({ value: 1.5, label: 'Weekend' });
    expect(saturday.amount).toBe(4.5);
  });

  it('detects overlap when session starts before happy hour and crosses into it', () => {
    // Wednesday 13:00 CST (19:00Z) for 120 min -> ends 15:00 CST (overlaps 14:00-18:00)
    expect(isInHappyHourWindow(baseRate(), {
      startedAt: '2026-12-09T19:00:00.000Z',
      minutes: 120,
      timeZone: CHI,
    })).toBe(true);

    // Wednesday 12:00 CST (18:00Z) for 120 min -> ends 14:00 CST exactly (half-open, no overlap)
    expect(isInHappyHourWindow(baseRate(), {
      startedAt: '2026-12-09T18:00:00.000Z',
      minutes: 120,
      timeZone: CHI,
    })).toBe(false);
  });

  it('handles overnight happy-hour windows and DST boundaries in venue timezone', () => {
    const overnight = baseRate({
      settings: { happy_hour_windows: [{ days: [5], start_time: '22:00', end_time: '02:00' }] },
    });
    // Saturday 2026-12-12 00:30 CST = 06:30 UTC (inside Friday 22:00 - Saturday 02:00 CST)
    expect(isInHappyHourWindow(overnight, {
      startedAt: '2026-12-12T06:30:00.000Z',
      minutes: 60,
      timeZone: CHI,
    })).toBe(true);

    // DST summer Wednesday 2026-07-08 14:30 CDT = 19:30 UTC (CDT is UTC-5)
    expect(isInHappyHourWindow(baseRate(), {
      startedAt: '2026-07-08T19:30:00.000Z',
      minutes: 60,
      timeZone: CHI,
    })).toBe(true);

    // Same instant in Los Angeles (12:30 PDT) is before 14:00
    expect(isInHappyHourWindow(baseRate(), {
      startedAt: '2026-07-08T19:30:00.000Z',
      minutes: 60,
      timeZone: 'America/Los_Angeles',
    })).toBe(false);
  });

  it('never stacks multipliers and preserves Auto Rake-Back floor rule', () => {
    // VIP is 3x, Happy Hour is 2x -> single largest (VIP 3x) wins
    const mult = rateMultiplier(baseRate({ vip_multiplier: 3, happy_hour_multiplier: 2 }), {
      startedAt: '2026-12-09T21:00:00.000Z',
      minutes: 60,
      timeZone: CHI,
      memberTier: 'vip',
    });
    expect(mult).toEqual({ value: 3, label: 'VIP' });

    // Happy Hour pays $6 for 2h; if Auto Rake-Back is $4/hr ($8 for 2h), floor wins
    const hhOut = hourlyRateComp([baseRate()], {
      minutes: 120,
      gameType: 'nlh',
      stakes: '1/2',
      startedAt: '2026-12-09T21:00:00.000Z',
      timeZone: CHI,
    });
    expect(chooseSeatAward({ hourly: hhOut, error: null }, 4, 120)).toEqual({ amount: 8, hourlyRate: null });
    expect(chooseSeatAward({ hourly: hhOut, error: null }, 2, 120)).toEqual({ amount: 6, hourlyRate: hhOut });
  });

  it('validates happy_hour_windows and persists them via POST/PUT /api/comps/rates + seatRateComps', async () => {
    expect(validateHappyHourWindows([{ days: [1, 2], start_time: '14:00', end_time: '18:00' }])).toBeNull();
    expect(validateHappyHourWindows([{ days: [], start_time: '14:00', end_time: '18:00' }])).toMatch(/At Least One Day/);
    expect(validateHappyHourWindows([{ days: [1], start_time: '14:00', end_time: '14:00' }])).toMatch(/Different/);
    expect(validateHappyHourWindows([{ days: [1], start_time: '25:00', end_time: '18:00' }])).toMatch(/HH:MM/);
    expect(formatHappyHourWindows(baseRate())).toBe('Mon-Fri 14:00 - 18:00');
    expect(describeRate(baseRate(), [baseRate()]).example).toContain('2x During Happy Hour (Mon-Fri 14:00 - 18:00)');

    const db = resetWithExtras({
      commander_staff: [MANAGER],
      poker_venues: [{ id: 12, timezone: CHI }],
      commander_tables: [{ id: 't1', venue_id: 12, table_number: 1, game_type: 'nlh', stakes: '1/2' }],
      commander_members: [{ id: 'm1', venue_id: 12, membership_tier: 'monthly', comp_balance: 0 }],
      commander_comp_rates: [],
    });

    const badRes = await call(ratesHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: {
        name: 'Bad HH',
        rate_type: 'hourly',
        comp_value: 2,
        settings: { happy_hour_windows: [{ days: [9], start_time: '14:00', end_time: '18:00' }] },
      },
    });
    expect(badRes.statusCode).toBe(400);

    const okRes = await call(ratesHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: {
        name: 'NLH Happy Hour',
        rate_type: 'hourly',
        comp_value: 1.5,
        min_stakes: '1/2',
        game_types: ['NLH'],
        happy_hour_multiplier: 2,
        settings: { happy_hour_windows: [{ days: [1, 2, 3, 4, 5], start_time: '14:00', end_time: '18:00' }] },
      },
    });
    expect(okRes.statusCode).toBe(201);
    expect(db.tables.commander_comp_rates[0].settings.happy_hour_windows).toEqual([
      { days: [1, 2, 3, 4, 5], start_time: '14:00', end_time: '18:00' },
    ]);

    // seatRateComps reads settings and applies the Happy Hour multiplier
    const earned = await seatRateComps(harness.client(), {
      venue_id: 12,
      table_number: 1,
      member_id: 'm1',
      started_at: '2026-12-09T21:00:00.000Z',
    }, 120);
    expect(earned.hourly.amount).toBe(6);
    expect(earned.hourly.multiplier.label).toBe('Happy Hour');
  });
});

describe('2. Tournament Comp Rates Wired End-to-End', () => {
  let db;
  beforeEach(() => {
    db = resetWithExtras({
      commander_staff: [MANAGER],
      poker_venues: [{ id: 12, timezone: CHI }],
      commander_members: [
        { id: 'mem-1', venue_id: 12, user_id: 'usr-1', first_name: 'Alex', last_name: 'River', membership_tier: 'monthly', membership_status: 'active', comp_balance: 10, comp_lifetime_earned: 10 },
      ],
      commander_comp_rates: [
        {
          id: 'rate-t1',
          venue_id: 12,
          name: 'Daily Tournament Bonus',
          rate_type: 'tournament',
          comp_value: 5,
          per_unit: 1,
          unit_label: 'entry',
          game_types: ['nlh'],
          weekday_multiplier: 1,
          weekend_multiplier: 1.5,
          happy_hour_multiplier: 2,
          vip_multiplier: 2,
          settings: {},
          is_active: true,
          is_default: true,
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
      commander_tournaments: [
        {
          id: 'trn-1',
          venue_id: 12,
          name: 'Nightly NLH',
          status: 'registration',
          variant: 'nlh',
          tournament_type: 'freezeout',
          buyin_amount: 100,
          buyin_fee: 20,
          starting_chips: 20000,
          max_entries: 100,
        },
      ],
      commander_tournament_entries: [],
      commander_cash_transactions: [],
      commander_self_exclusions: [],
      commander_spending_limits: [],
      commander_member_comp_log: [],
      profiles: [{ id: 'usr-1', display_name: 'Alex River', first_name: 'Alex', last_name: 'River' }],
    });
    installCompLedger(db);
  });

  it('awards tournament comps idempotently per entry and skips walk-in non-members', async () => {
    const tournament = db.tables.commander_tournaments[0];
    const entry = { id: 'ent-100', tournament_id: 'trn-1', player_id: 'usr-1', registered_at: '2026-12-09T20:00:00.000Z' };

    const first = await awardTournamentEntryComp(harness.client(), { tournament, entry });
    expect(first.awarded).toBe(5);
    expect(first.replayed).toBe(false);
    expect(db.tables.commander_members[0].comp_balance).toBe(15);
    expect(db.tables.commander_member_comp_log[0].idempotency_key).toBe('tournament-entry:ent-100');

    // Replay with the same entry ID never double-awards
    const second = await awardTournamentEntryComp(harness.client(), { tournament, entry });
    expect(second.awarded).toBe(0);
    expect(second.replayed).toBe(true);
    expect(db.tables.commander_members[0].comp_balance).toBe(15);
    expect(db.tables.commander_member_comp_log).toHaveLength(1);

    // Walk-in non-member entry is unaffected
    const walkIn = await awardTournamentEntryComp(harness.client(), {
      tournament,
      entry: { id: 'ent-walkin', tournament_id: 'trn-1', player_id: null, registered_at: '2026-12-09T20:00:00.000Z' },
    });
    expect(walkIn.awarded).toBe(0);
    expect(db.tables.commander_member_comp_log).toHaveLength(1);
  });

  it('POST /api/tournaments/[id]/register and /entries automatically award tournament comps for club members', async () => {
    const regRes = await call(registerHandler, {
      method: 'POST',
      query: { id: 'trn-1' },
      headers: await staffHeader(MANAGER),
      body: { member_id: 'mem-1', player_name: 'Alex River', payment_method: 'cash' },
    });
    expect(regRes.statusCode).toBe(201);
    expect(regRes.body.data.comp_awarded).toBeGreaterThan(0);
    expect(db.tables.commander_member_comp_log).toHaveLength(1);
    expect(db.tables.commander_member_comp_log[0].idempotency_key).toMatch(/^tournament-entry:/);

    // entries.js POST also awards when registering a club member
    const entRes = await call(entriesHandler, {
      method: 'POST',
      query: { id: 'trn-1' },
      headers: await staffHeader(MANAGER),
      body: { member_id: 'mem-1', player_name: 'Alex River' },
    });
    expect(entRes.statusCode).toBe(201);
    expect(entRes.body.data.comp_awarded).toBeGreaterThan(0);
    expect(db.tables.commander_member_comp_log).toHaveLength(2);
    expect(tournamentRateComp(db.tables.commander_comp_rates, { gameType: 'nlh', startedAt: '2026-12-09T20:00:00Z', timeZone: CHI }).amount).toBe(5);
  });
});

describe('3. Self-Exclusion & Banned-Player Gate on POST /api/comps/redeem', () => {
  let db;
  beforeEach(() => {
    db = resetWithExtras({
      commander_staff: [CASHIER],
      commander_members: [
        { id: 'mem-ok', venue_id: 12, user_id: 'usr-ok', first_name: 'Pat', last_name: 'Player', comp_balance: 80, time_balance_minutes: 0, membership_status: 'active', notes: null },
        { id: 'mem-ban', venue_id: 12, user_id: 'usr-ban', first_name: 'Bob', last_name: 'Banned', comp_balance: 80, time_balance_minutes: 0, membership_status: 'banned', notes: null },
        { id: 'mem-susp', venue_id: 12, user_id: 'usr-susp', first_name: 'Sam', last_name: 'Suspended', comp_balance: 80, time_balance_minutes: 0, membership_status: 'suspended', notes: null },
      ],
      commander_self_exclusions: [],
      commander_member_comp_log: [],
    });
    installCompLedger(db);
  });

  const redeem = async (memberId) => call(redeemHandler, {
    method: 'POST',
    headers: await staffHeader(CASHIER),
    body: { venue_id: 12, member_id: memberId, amount: 20, redemption_type: 'food_beverage', idempotency_key: `rd-${memberId}` },
  });

  it('refuses HTTP 403 PLAYER_EXCLUDED when active self-exclusion matches member_id', async () => {
    db.tables.commander_self_exclusions.push({
      id: 'ex-1',
      venue_id: 12,
      member_id: 'mem-ok',
      player_id: null,
      exclusion_type: 'self_exclusion',
      exclusion_status: 'active',
      scope: 'venue',
      expires_at: new Date(Date.now() + 86400000).toISOString(),
      lifted_at: null,
    });
    const res = await redeem('mem-ok');
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('PLAYER_EXCLUDED');
    expect(db.tables.commander_members[0].comp_balance).toBe(80);
    expect(db.tables.commander_member_comp_log).toHaveLength(0);
  });

  it('refuses HTTP 403 PLAYER_EXCLUDED when active global/network self-exclusion matches linked user_id', async () => {
    db.tables.commander_self_exclusions.push({
      id: 'ex-2',
      venue_id: 99,
      member_id: null,
      player_id: 'usr-ok',
      exclusion_type: 'permanent',
      exclusion_status: 'active',
      scope: 'network',
      expires_at: null,
      lifted_at: null,
    });
    const res = await redeem('mem-ok');
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('PLAYER_EXCLUDED');
    expect(db.tables.commander_members[0].comp_balance).toBe(80);
  });

  it('refuses HTTP 403 PLAYER_BANNED for banned and suspended members before debiting', async () => {
    const banRes = await redeem('mem-ban');
    expect(banRes.statusCode).toBe(403);
    expect(banRes.body.code).toBe('PLAYER_BANNED');
    expect(db.tables.commander_members[1].comp_balance).toBe(80);

    const suspRes = await redeem('mem-susp');
    expect(suspRes.statusCode).toBe(403);
    expect(suspRes.body.code).toBe('PLAYER_BANNED');
    expect(db.tables.commander_members[2].comp_balance).toBe(80);
  });

  it('allows redemption when exclusion is expired or lifted', async () => {
    db.tables.commander_self_exclusions.push(
      { id: 'ex-old', venue_id: 12, member_id: 'mem-ok', player_id: null, exclusion_type: 'cooling_off', scope: 'venue', expires_at: '2020-01-01T00:00:00Z', lifted_at: null },
      { id: 'ex-lifted', venue_id: 12, member_id: null, player_id: 'usr-ok', exclusion_type: 'self_exclusion', scope: 'network', expires_at: null, lifted_at: '2026-01-01T00:00:00Z' }
    );
    const res = await redeem('mem-ok');
    expect(res.statusCode).toBe(200);
    expect(db.tables.commander_members[0].comp_balance).toBe(60);
  });
});

describe('4. SQL fn_commander_comp_totals RPC + Graceful 42883 / PGRST202 Fallback', () => {
  it('consumes fn_commander_comp_totals when installed', async () => {
    const nowIso = new Date().toISOString();
    const db = resetWithExtras({
      commander_staff: [MANAGER],
      poker_venues: [{ id: 12, timezone: CHI }],
      commander_members: [{ id: 'm1', venue_id: 12, first_name: 'Pat', last_name: 'Player', comp_balance: 145 }],
      commander_member_comp_log: [
        { id: 'l-today', venue_id: 12, member_id: 'm1', amount: 25, type: 'award', created_at: nowIso },
      ],
    });
    db.rpcHandlers.fn_commander_comp_totals = (args) => {
      expect(args.p_venue_id).toBe(12);
      return {
        data: [{
          all_time_awarded: 12500.5,
          all_time_redeemed: 8100.25,
          all_time_expired: 400.0,
          tx_count: 932,
          active_balance_sum: 4000.25,
        }],
        error: null,
      };
    };

    const res = await call(balancesHandler, {
      method: 'GET',
      query: { history: 'true', venue_id: '12' },
      headers: await staffHeader(MANAGER),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.summary).toMatchObject({
      today: 25,
      all_time: 12500.5,
      total_redeemed: 8100.25,
      total_expired: 400,
      active_balance_sum: 4000.25,
      total_count: 932,
      totals_source: 'rpc',
      truncated: false,
    });
  });

  it('falls back seamlessly on PGRST202 / 42883 and excludes expired entries from awarded total', async () => {
    const oldIso = '2026-01-10T18:00:00.000Z';
    const db = resetWithExtras({
      commander_staff: [MANAGER],
      poker_venues: [{ id: 12, timezone: CHI }],
      commander_members: [{ id: 'm1', venue_id: 12, first_name: 'Pat', last_name: 'Player', comp_balance: 30 }],
      commander_member_comp_log: [
        { id: 'l-1', venue_id: 12, member_id: 'm1', amount: 100, type: 'award', created_at: oldIso },
        { id: 'l-2', venue_id: 12, member_id: 'm1', amount: -40, type: 'redeem', created_at: oldIso },
        { id: 'l-3', venue_id: 12, member_id: 'm1', amount: -30, type: 'expired', created_at: oldIso },
      ],
    });
    db.rpcHandlers.fn_commander_comp_totals = () => ({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function public.fn_commander_comp_totals' },
    });

    const res = await call(balancesHandler, {
      method: 'GET',
      query: { history: 'true', venue_id: '12' },
      headers: await staffHeader(MANAGER),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.summary).toMatchObject({
      all_time: 100,
      total_redeemed: 40,
      total_expired: 30,
      total_count: 1,
      totals_source: 'paged',
    });
  });
});

describe('5. Inactivity Comp Expiry Policy, Aging, Warnings & Idempotent Expiry', () => {
  const DAY = 24 * 60 * 60 * 1000;
  let db;

  beforeEach(() => {
    const now = Date.now();
    db = resetWithExtras({
      commander_staff: [OWNER, MANAGER, FLOOR],
      poker_venues: [{ id: 12, timezone: CHI }],
      commander_venue_settings: [
        { venue_id: 12, desk_customization: { comp_expiry_days: 90, comp_expiry_warning_days: 14 }, updated_at: new Date(now).toISOString() },
      ],
      commander_members: [
        // Active (10 days ago)
        { id: 'm-active', venue_id: 12, user_id: 'u-1', first_name: 'Active', last_name: 'Player', comp_balance: 40, last_visit: new Date(now - 10 * DAY).toISOString(), created_at: new Date(now - 200 * DAY).toISOString() },
        // Expiring soon (82 days inactive -> 8 days left under 90-day policy)
        { id: 'm-warn', venue_id: 12, user_id: 'u-2', first_name: 'Warn', last_name: 'Soon', email: 'warn@example.com', comp_balance: 60, last_visit: new Date(now - 82 * DAY).toISOString(), created_at: new Date(now - 200 * DAY).toISOString() },
        // Eligible for expiry (105 days inactive)
        { id: 'm-exp', venue_id: 12, user_id: 'u-3', first_name: 'Stale', last_name: 'Member', comp_balance: 55, last_visit: new Date(now - 105 * DAY).toISOString(), created_at: new Date(now - 200 * DAY).toISOString() },
      ],
      commander_member_comp_log: [],
      commander_notifications: [],
    });
    installCompLedger(db);
    db.rpcHandlers.fn_commander_desk_patch = (a) => {
      const row = db.tables.commander_venue_settings.find((r) => String(r.venue_id) === String(a.p_venue_id));
      if (row) {
        row.desk_customization = { ...(row.desk_customization || {}), [a.p_path[0]]: a.p_value };
        row.updated_at = new Date().toISOString();
      }
      return { data: { ok: true, updated_at: row?.updated_at }, error: null };
    };
  });

  it('computes accurate comp liability aging summary and validates policy bounds', () => {
    expect(readCompExpiryPolicy({})).toEqual({ comp_expiry_days: 0, comp_expiry_warning_days: 14 });
    expect(validateCompExpiryPolicy({ comp_expiry_days: 90, comp_expiry_warning_days: 14 })).toBeNull();
    expect(validateCompExpiryPolicy({ comp_expiry_days: 10, comp_expiry_warning_days: 14 })).toMatch(/Less Than/);
    expect(validateCompExpiryPolicy({ comp_expiry_days: -5 })).toMatch(/Whole Number/);

    const summary = summarizeCompLiabilityAging(db.tables.commander_members, {
      expiryDays: 90,
      warningDays: 14,
      now: new Date(),
    });
    expect(summary.total_liability).toBe(155);
    expect(summary.active_member_count).toBe(3);
    expect(summary.expiring_soon_count).toBe(1);
    expect(summary.expiring_soon_amount).toBe(60);
    expect(summary.eligible_expiry_count).toBe(1);
    expect(summary.eligible_expiry_amount).toBe(55);
  });

  it('enforces owner/manager-only PUT/POST and deduplicates expiry warnings', async () => {
    // Floor cannot modify policy or run expiry actions
    const denied = await call(expiryHandler, {
      method: 'PUT',
      headers: await staffHeader(FLOOR),
      body: { comp_expiry_days: 180, comp_expiry_warning_days: 14 },
    });
    expect(denied.statusCode).toBe(403);

    // Owner updates policy
    const saved = await call(expiryHandler, {
      method: 'PUT',
      headers: await staffHeader(OWNER),
      body: { comp_expiry_days: 90, comp_expiry_warning_days: 14 },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.body.data.expiring_soon_count).toBe(1);

    // Send Expiry Warnings: sends once, deduplicates on second call
    const warn1 = await call(expiryHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { action: 'send_warnings' },
    });
    expect(warn1.statusCode).toBe(200);
    expect(warn1.body.data.warned_count).toBe(1);
    expect(db.tables.commander_notifications).toHaveLength(1);
    expect(db.tables.commander_notifications[0].notification_type).toBe('custom');
    expect(db.tables.commander_notifications[0].metadata.subtype).toBe('comp_expiry_warning');

    const warn2 = await call(expiryHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { action: 'send_warnings' },
    });
    expect(warn2.statusCode).toBe(200);
    expect(warn2.body.data.warned_count).toBe(0);
    expect(warn2.body.data.skipped_already_warned).toBe(1);
    expect(db.tables.commander_notifications).toHaveLength(1);
  });

  it('atomically zeroes eligible inactive balances idempotently with type expired', async () => {
    const exp1 = await call(expiryHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { action: 'expire_inactive' },
    });
    expect(exp1.statusCode).toBe(200);
    expect(exp1.body.data.expired_count).toBe(1);
    expect(exp1.body.data.total_expired_amount).toBe(55);

    const stale = db.tables.commander_members.find((m) => m.id === 'm-exp');
    expect(stale.comp_balance).toBe(0);
    expect(db.tables.commander_member_comp_log[0].type).toBe('expired');
    expect(db.tables.commander_member_comp_log[0].amount).toBe(-55);

    // Second click does not double-expire
    const exp2 = await call(expiryHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { action: 'expire_inactive' },
    });
    expect(exp2.statusCode).toBe(200);
    expect(exp2.body.data.expired_count).toBe(0);
    expect(db.tables.commander_member_comp_log).toHaveLength(1);
  });
});

describe('6. Kiosk Self-Service Comp Redemption API & Thermal Voucher Print Job', () => {
  let db;
  beforeEach(() => {
    db = resetWithExtras({
      commander_staff: [CASHIER],
      commander_venue_settings: [{ venue_id: 12, time_billing_rate: 12 }],
      commander_members: [
        { id: 'km-1', venue_id: 12, user_id: 'ku-1', first_name: 'Jordan', last_name: 'Ace', member_number: 'MEM-4201', comp_balance: 50, time_balance_minutes: 0, membership_status: 'active', notes: null },
        { id: 'km-ban', venue_id: 12, user_id: 'ku-2', first_name: 'Banned', last_name: 'Player', member_number: 'MEM-9999', comp_balance: 50, time_balance_minutes: 0, membership_status: 'banned', notes: null },
      ],
      commander_self_exclusions: [],
      commander_member_comp_log: [],
      commander_print_jobs: [],
    });
    installCompLedger(db);
  });

  it('returns venue redemption menu on GET and rejects insufficient balance on POST', async () => {
    const getRes = await call(kioskRedeemHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: await staffHeader(CASHIER),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.menu).toHaveLength(4);
    expect(getRes.body.data.time_billing_rate).toBe(12);

    const tooMuch = await call(kioskRedeemHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        member_id: 'km-1',
        amount: 75,
        redemption_type: 'food_beverage',
        idempotency_key: 'kiosk-too-much-1',
      },
    });
    expect(tooMuch.statusCode).toBe(400);
    expect(tooMuch.body.code).toBe('INSUFFICIENT_BALANCE');
    expect(db.tables.commander_print_jobs).toHaveLength(0);
  });

  it('debits balance, queues thermal print job, renders HTML, and is double-tap idempotent', async () => {
    const body = {
      member_id: 'km-1',
      amount: 25,
      redemption_type: 'food_beverage',
      idempotency_key: 'kiosk-tap-123',
    };
    const first = await call(kioskRedeemHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body,
    });
    expect(first.statusCode).toBe(200);
    expect(first.body.data.voucher_code).toMatch(/^KV-12-[A-F0-9]{6}$/);
    expect(first.body.data.new_balance).toBe(25);
    expect(first.body.data.replayed).toBe(false);
    expect(db.tables.commander_members[0].comp_balance).toBe(25);
    expect(db.tables.commander_print_jobs).toHaveLength(1);

    const job = db.tables.commander_print_jobs[0];
    expect(job.job_type).toBe('custom');
    expect(job.payload.receipts[0].receipt_kind).toBe('comp_voucher');
    expect(job.payload.receipts[0].voucher_code).toBe(first.body.data.voucher_code);
    const html = buildJobHtml(job);
    expect(html).toContain('COMP REDEMPTION VOUCHER');
    expect(html).toContain(first.body.data.voucher_code);

    // Double-tap with same idempotency_key: no second debit, no second print job
    const replay = await call(kioskRedeemHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.data.replayed).toBe(true);
    expect(replay.body.data.voucher_code).toBe(first.body.data.voucher_code);
    expect(db.tables.commander_members[0].comp_balance).toBe(25);
    expect(db.tables.commander_print_jobs).toHaveLength(1);
  });

  it('refuses banned and self-excluded members before debiting or queuing print jobs', async () => {
    const banRes = await call(kioskRedeemHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { member_id: 'km-ban', amount: 10, redemption_type: 'merchandise', idempotency_key: 'kiosk-ban-1' },
    });
    expect(banRes.statusCode).toBe(403);
    expect(banRes.body.code).toBe('PLAYER_BANNED');
    expect(db.tables.commander_print_jobs).toHaveLength(0);

    db.tables.commander_self_exclusions.push({
      id: 'kex-1',
      venue_id: 12,
      member_id: 'km-1',
      player_id: null,
      exclusion_type: 'self_exclusion',
      scope: 'venue',
      expires_at: null,
      lifted_at: null,
    });
    const exRes = await call(kioskRedeemHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { member_id: 'km-1', amount: 10, redemption_type: 'tournament_credit', idempotency_key: 'kiosk-ex-1' },
    });
    expect(exRes.statusCode).toBe(403);
    expect(exRes.body.code).toBe('PLAYER_EXCLUDED');
    expect(db.tables.commander_members[0].comp_balance).toBe(50);
    expect(db.tables.commander_print_jobs).toHaveLength(0);
  });
});
