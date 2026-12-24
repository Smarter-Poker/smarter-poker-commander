import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  staff: { id: '11111111-1111-4111-8111-111111111111', venue_id: 41, role: 'manager', display_name: 'Maya Manager' },
  overrideStaff: null,
  authedUser: null,
  tables: {},
  inserts: [],
  rpcHandler: null,
  auditCalls: [],
}));

function makeBuilder(table) {
  const ctx = { table, op: 'select', filters: {}, payload: null };
  const b = {
    select: vi.fn(() => b),
    eq: vi.fn((col, val) => { ctx.filters[col] = val; return b; }),
    ilike: vi.fn((col, val) => { ctx.filters[col] = val; return b; }),
    is: vi.fn((col, val) => { ctx.filters[col] = val; return b; }),
    gte: vi.fn(() => b),
    order: vi.fn(() => b),
    limit: vi.fn(() => b),
    insert: vi.fn((payload) => {
      ctx.op = 'insert';
      ctx.payload = payload;
      state.inserts.push({ table, payload });
      return b;
    }),
    upsert: vi.fn((payload) => {
      ctx.op = 'upsert';
      ctx.payload = payload;
      return b;
    }),
    update: vi.fn((payload) => {
      ctx.op = 'update';
      ctx.payload = payload;
      return b;
    }),
    maybeSingle: vi.fn(async () => {
      const h = state.tables[table];
      if (typeof h === 'function') return h(ctx);
      return h || { data: null, error: null };
    }),
    then: (resolve) => {
      const h = state.tables[table];
      const res = typeof h === 'function' ? h(ctx) : (h || { data: [], error: null });
      return Promise.resolve(res).then(resolve);
    },
  };
  return b;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: vi.fn((table) => makeBuilder(table)),
    rpc: vi.fn(async (name, params) => {
      if (state.rpcHandler) return state.rpcHandler(name, params);
      return { data: null, error: null };
    }),
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async () => state.staff),
  guardManager: vi.fn(async (_req, res) => {
    if (!state.staff || !['owner', 'manager', 'admin'].includes(state.staff.role)) {
      res.status(403).json({ success: false, error: 'Manager Required' });
      return null;
    }
    return state.staff;
  }),
  verifyStaffSession: vi.fn(async () => (state.overrideStaff ? { staff: state.overrideStaff } : null)),
  getUser: vi.fn(async () => state.authedUser),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));
vi.mock('../../src/lib/commander/rateLimit', () => ({
  checkMemoryRateLimit: () => ({ allowed: true }),
}));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({
  requireServiceRoleKey: () => 'test-service-key',
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));
vi.mock('../../src/lib/commander/staffAudit', () => ({
  recordStaffAction: vi.fn(async (entry) => { state.auditCalls.push(entry); }),
}));

import adjustmentsHandler from '../../pages/api/memberships/reward-adjustments';
import analyticsHandler from '../../pages/api/memberships/rewards-analytics';
import rewardsHandler from '../../pages/api/memberships/rewards';
import membershipPlansHandler from '../../pages/api/membership-plans';
import publicRewardsHandler from '../../pages/api/memberships/public-rewards';
import publicOfferingsHandler from '../../pages/api/public/venue-offerings';

function makeRes() {
  const res = {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader: vi.fn((k, v) => { res.headers[k] = v; }),
    status: vi.fn((code) => { res.statusCode = code; return res; }),
    json: vi.fn((payload) => { res.body = payload; return res; }),
  };
  return res;
}

const MEMBER_ID = '10000000-0000-4000-8000-000000000001';

describe('Rewards Suite v2 — Live API Route Handlers', () => {
  beforeEach(() => {
    state.staff = { id: '11111111-1111-4111-8111-111111111111', venue_id: 41, role: 'manager', display_name: 'Maya Manager' };
    state.overrideStaff = null;
    state.authedUser = null;
    state.tables = {};
    state.inserts = [];
    state.rpcHandler = null;
    state.auditCalls = [];
  });

  it('reward-adjustments: enforces manager/PIN auth, writes ledger row, recomputes rewards, and logs audit', async () => {
    state.staff = { id: '22222222-2222-4222-8222-222222222222', venue_id: 41, role: 'floor', display_name: 'Sam Floor' };
    const deniedRes = makeRes();
    await adjustmentsHandler(
      { method: 'POST', headers: {}, query: {}, body: { venue_id: 41, member_id: MEMBER_ID, points_delta: 100, reason: 'Promo' } },
      deniedRes
    );
    expect(deniedRes.statusCode).toBe(403);

    // Cross-venue manager PIN override must fail closed with 403.
    state.overrideStaff = { id: '33333333-3333-4333-8333-333333333333', venue_id: 99, role: 'manager', display_name: 'Other Venue Mgr' };
    const crossVenueRes = makeRes();
    await adjustmentsHandler(
      {
        method: 'POST',
        headers: { 'x-staff-override': JSON.stringify({ sig: 'verified' }) },
        query: {},
        body: { venue_id: 41, member_id: MEMBER_ID, points_delta: 50, reason: 'Cross Venue Attempt' },
      },
      crossVenueRes
    );
    expect(crossVenueRes.statusCode).toBe(403);

    // With verified same-venue manager PIN override header, succeeds and writes adjustment + audit log.
    state.overrideStaff = { id: '11111111-1111-4111-8111-111111111111', venue_id: 41, role: 'manager', display_name: 'Maya Manager' };
    state.tables.commander_members = { data: { id: MEMBER_ID, venue_id: 41, first_name: 'Alex', last_name: 'Rivera' }, error: null };
    state.tables.commander_reward_point_adjustments = (ctx) => ({ data: { id: 'adj-1', ...ctx.payload }, error: null });
    state.tables.commander_reward_tier_events = { data: [], error: null };
    const emitted = [];
    state.tables.commander_member_events = (ctx) => { emitted.push(...ctx.payload); return { data: [], error: null }; };
    state.rpcHandler = async (name) => {
      if (name === 'commander_member_play_rewards') {
        return { data: { configured: true, enabled: true, tier: 'VIP', tier_label: 'Black Card', points: 200, status_match_tier: 'VIP' }, error: null };
      }
      return { data: null, error: null };
    };

    const okRes = makeRes();
    await adjustmentsHandler(
      {
        method: 'POST',
        headers: { 'x-staff-override': JSON.stringify({ sig: 'verified' }) },
        query: {},
        body: { venue_id: 41, member_id: MEMBER_ID, points_delta: 200, floor_tier: 'VIP', floor_expires_days: 90, reason: 'Matched Competitor Card' },
      },
      okRes
    );
    expect(okRes.statusCode).toBe(201);
    expect(okRes.body.success).toBe(true);
    expect(state.inserts.some((i) => i.table === 'commander_reward_point_adjustments' && i.payload.floor_tier === 'VIP')).toBe(true);
    expect(state.auditCalls).toHaveLength(1);
    expect(state.auditCalls[0].action).toBe('rewards_status_match');
    // Phase 5: the adjustment is announced on the member event stream once.
    expect(emitted).toEqual([expect.objectContaining({
      venue_id: 41, event_type: 'reward.adjustment_created', subject_id: 'adj-1', dedupe_key: 'reward.adjustment_created:adj-1',
      payload: expect.objectContaining({ source: 'status_match', points_delta: 200, floor_tier: 'VIP' }),
    })]);

    // 'Standard' is never a valid status-match floor tier.
    const stdFloorRes = makeRes();
    await adjustmentsHandler(
      {
        method: 'POST',
        headers: { 'x-staff-override': JSON.stringify({ sig: 'verified' }) },
        query: {},
        body: { venue_id: 41, member_id: MEMBER_ID, points_delta: 0, floor_tier: 'Standard', reason: 'Invalid Base Match' },
      },
      stdFloorRes
    );
    expect(stdFloorRes.statusCode).toBe(400);
  });

  it('memberships/rewards: enables PIN-override adjustment trigger for cashier/floor and marks requires_manager_pin accurately', async () => {
    state.rpcHandler = async (name) => {
      if (name === 'commander_member_play_rewards') {
        return { data: { configured: true, enabled: true, tier: 'Gold', tier_label: 'Shark', points: 150, tier_count: 5 }, error: null };
      }
      return { data: null, error: null };
    };
    state.tables.commander_reward_point_adjustments = { data: [], error: null };
    state.tables.commander_reward_tier_events = { data: [], error: null };
    state.tables.commander_venue_reward_rules = {
      data: { standard_label: 'Player', gold_label: 'Shark', platinum_label: 'Crusher', vip_label: 'Legend', tier5_label: 'Founder' },
      error: null,
    };

    state.staff = { id: '22222222-2222-4222-8222-222222222222', venue_id: 41, role: 'cashier', display_name: 'Casey Cashier' };
    const cashierRes = makeRes();
    await rewardsHandler({ method: 'GET', headers: {}, query: { venue_id: '41', member_id: MEMBER_ID } }, cashierRes);
    expect(cashierRes.statusCode).toBe(200);
    expect(cashierRes.body.data.can_adjust).toBe(true);
    expect(cashierRes.body.data.requires_manager_pin).toBe(true);
    expect(cashierRes.body.data.tier_labels.Tier5).toBe('Founder');

    state.staff = { id: '11111111-1111-4111-8111-111111111111', venue_id: 41, role: 'owner', display_name: 'Otis Owner' };
    const ownerRes = makeRes();
    await rewardsHandler({ method: 'GET', headers: {}, query: { venue_id: '41', member_id: MEMBER_ID } }, ownerRes);
    expect(ownerRes.statusCode).toBe(200);
    expect(ownerRes.body.data.can_adjust).toBe(true);
    expect(ownerRes.body.data.requires_manager_pin).toBe(false);
  });

  it('membership-plans POST: validates and persists price_change_policy', async () => {
    state.tables.commander_membership_plans = (ctx) => {
      if (ctx.op === 'insert') return { data: { id: 'plan-new', ...ctx.payload }, error: null };
      return { data: null, error: null };
    };

    const badPolicyRes = makeRes();
    await membershipPlansHandler(
      {
        method: 'POST',
        headers: {},
        query: { venue_id: '41' },
        body: { tier: 'founders', name: 'Founders Pass', price_monthly: 99, price_change_policy: 'bogus_policy' },
      },
      badPolicyRes
    );
    expect(badPolicyRes.statusCode).toBe(400);

    const okPolicyRes = makeRes();
    await membershipPlansHandler(
      {
        method: 'POST',
        headers: {},
        query: { venue_id: '41' },
        body: { tier: 'founders', name: 'Founders Pass', price_monthly: 99, price_change_policy: 'grandfather_existing' },
      },
      okPolicyRes
    );
    expect(okPolicyRes.statusCode).toBe(201);
    expect(okPolicyRes.body.data.plan.price_change_policy).toBe('grandfather_existing');
  });

  it('rewards-analytics: enforces role guard on GET (blocks dealer/security), serves live tier summary, and validates dry-run preview rules on POST', async () => {
    state.staff = { id: '44444444-4444-4444-8444-444444444444', venue_id: 41, role: 'dealer', display_name: 'Dan Dealer' };
    const dealerRes = makeRes();
    await analyticsHandler({ method: 'GET', headers: {}, query: { venue_id: '41' } }, dealerRes);
    expect(dealerRes.statusCode).toBe(403);

    state.staff = { id: '55555555-5555-4555-8555-555555555555', venue_id: 41, role: 'security', display_name: 'Sam Security' };
    const securityRes = makeRes();
    await analyticsHandler({ method: 'GET', headers: {}, query: { venue_id: '41' } }, securityRes);
    expect(securityRes.statusCode).toBe(403);

    state.staff = { id: '11111111-1111-4111-8111-111111111111', venue_id: 41, role: 'manager', display_name: 'Maya Manager' };
    state.rpcHandler = async (name, params) => {
      expect(name).toBe('commander_venue_rewards_summary');
      return {
        data: {
          total_members: 120,
          tiered_member_count: 18,
          current_distribution: { Standard: 102, Gold: 10, Platinum: 5, VIP: 3, Tier5: 0 },
          almost_next_tier: [{ member_id: MEMBER_ID, points_to_next: 15, hours_to_next: 1.5 }],
          preview: params.p_preview ? { upgrades_count: 4, downgrades_count: 1, unchanged_count: 115 } : null,
        },
        error: null,
      };
    };

    const getRes = makeRes();
    await analyticsHandler({ method: 'GET', headers: {}, query: { venue_id: '41' } }, getRes);
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.tiered_member_count).toBe(18);
    expect(getRes.body.data.almost_next_tier).toHaveLength(1);

    const badPostRes = makeRes();
    await analyticsHandler(
      { method: 'POST', headers: {}, query: { venue_id: '41' }, body: { preview_rules: { enabled: true, points_per_hour: 10, gold_points: 500, platinum_points: 200, vip_points: 100 } } },
      badPostRes
    );
    expect(badPostRes.statusCode).toBe(400);

    const okPostRes = makeRes();
    await analyticsHandler(
      { method: 'POST', headers: {}, query: { venue_id: '41' }, body: { preview_rules: { enabled: true, points_per_hour: 10, gold_points: 80, platinum_points: 200, vip_points: 400 } } },
      okPostRes
    );
    expect(okPostRes.statusCode).toBe(200);
    expect(okPostRes.body.data.preview.upgrades_count).toBe(4);
  });

  it('public-rewards: hides inactive/unconfigured programs, rejects phone/member-number enumeration, and returns card-QR rewards without PII', async () => {
    state.tables.poker_venues = { data: { id: 41, name: 'Closed Club', city: 'Austin', state: 'TX', is_active: false }, error: null };
    state.tables.commander_venue_reward_rules = { data: { venue_id: 41, enabled: true, program_name: 'Hidden' }, error: null };
    const inactiveRes = makeRes();
    await publicRewardsHandler({ method: 'GET', headers: {}, query: { venue_id: '41' } }, inactiveRes);
    expect(inactiveRes.statusCode).toBe(404);

    state.tables.poker_venues = { data: { id: 41, name: 'River Club', city: 'Austin', state: 'TX', is_active: true }, error: null };
    state.tables.commander_venue_reward_rules = { data: null, error: null };

    const uncfgRes = makeRes();
    await publicRewardsHandler({ method: 'GET', headers: {}, query: { venue_id: '41' } }, uncfgRes);
    expect(uncfgRes.statusCode).toBe(200);
    expect(uncfgRes.body.data.enabled).toBe(false);
    expect(uncfgRes.body.data.ladder).toBeNull();

    // Active rewards program: reject bare phone/member number with 401.
    state.tables.commander_venue_reward_rules = {
      data: { venue_id: 41, enabled: true, program_name: 'River Rewards', points_per_hour: 10, gold_points: 100, platinum_points: 250, vip_points: 500 },
      error: null,
    };
    const enumRes = makeRes();
    await publicRewardsHandler({ method: 'POST', headers: {}, query: {}, body: { venue_id: 41, code: '5125550199' } }, enumRes);
    expect(enumRes.statusCode).toBe(401);

    // Valid card QR secret succeeds with first name only.
    state.tables.commander_members = { data: [{ id: MEMBER_ID, venue_id: 41, first_name: 'Alex' }], error: null };
    state.rpcHandler = async (name) => {
      if (name === 'fn_rate_limit_blocked') return { data: 0, error: null };
      if (name === 'commander_member_play_rewards') return { data: { configured: true, enabled: true, tier: 'Gold', tier_label: 'Pro', points: 140 }, error: null };
      return { data: null, error: null };
    };
    const cardRes = makeRes();
    await publicRewardsHandler({ method: 'POST', headers: {}, query: {}, body: { venue_id: 41, code: 'CMD-41-AB12CD34' } }, cardRes);
    expect(cardRes.statusCode).toBe(200);
    expect(cardRes.body.data.member_first_name).toBe('Alex');
    expect(cardRes.body.data.rewards.tier_label).toBe('Pro');

    // Cookie-authenticated player session (without Bearer Authorization header) succeeds via getUser().
    state.authedUser = { id: '99999999-9999-4999-8999-999999999999' };
    const cookieRes = makeRes();
    await publicRewardsHandler({ method: 'POST', headers: {}, query: {}, body: { venue_id: 41 } }, cookieRes);
    expect(cookieRes.statusCode).toBe(200);
    expect(cookieRes.body.data.member_first_name).toBe('Alex');
    expect(cookieRes.body.data.rewards.tier_label).toBe('Pro');
  });

  it('public/venue-offerings: strictly opt-in and zero-PII', async () => {
    state.tables.poker_venues = { data: { id: 41, name: 'River Club', city: 'Austin', state: 'TX', is_active: true }, error: null };
    state.tables.commander_venue_settings = { data: { desk_customization: { tc_config: { paid_memberships_enabled: true, publish_membership_plans: false } } }, error: null };
    state.tables.commander_venue_reward_rules = { data: { venue_id: 41, enabled: true, publish_on_public_page: false, program_name: 'Private Rewards' }, error: null };
    state.tables.commander_membership_plans = { data: [{ tier: 'monthly', name: 'Monthly Membership', price_monthly: 30, is_active: true }], error: null };

    const privateRes = makeRes();
    await publicOfferingsHandler({ method: 'GET', headers: {}, query: { venue_id: '41' } }, privateRes);
    expect(privateRes.statusCode).toBe(200);
    expect(privateRes.body.data.membership_plans_published).toBe(false);
    expect(privateRes.body.data.membership_plans).toBeNull();
    expect(privateRes.body.data.earned_rewards_published).toBe(false);
    expect(privateRes.body.data.earned_rewards).toBeNull();

    // Opt both in -> published cleanly without subscriber counts or internal IDs.
    state.tables.commander_venue_settings = { data: { desk_customization: { tc_config: { paid_memberships_enabled: true, publish_membership_plans: true } } }, error: null };
    state.tables.commander_venue_reward_rules = {
      data: { venue_id: 41, enabled: true, publish_on_public_page: true, program_name: 'River Club Rewards', points_per_hour: 15, gold_points: 100, platinum_points: 250, vip_points: 500 },
      error: null,
    };
    const publicRes = makeRes();
    await publicOfferingsHandler({ method: 'GET', headers: {}, query: { venue_id: '41' } }, publicRes);
    expect(publicRes.statusCode).toBe(200);
    expect(publicRes.body.data.membership_plans_published).toBe(true);
    expect(publicRes.body.data.membership_plans).toHaveLength(1);
    expect(publicRes.body.data.membership_plans[0].price_monthly).toBe(30);
    expect(publicRes.body.data.membership_plans[0].active_member_count).toBeUndefined();
    expect(publicRes.body.data.earned_rewards_published).toBe(true);
    expect(publicRes.body.data.earned_rewards.program_name).toBe('River Club Rewards');
  });
});
