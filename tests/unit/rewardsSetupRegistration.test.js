import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildRewardRulesFromTemplate } from '../../src/lib/commander/venueRewards';

const state = vi.hoisted(() => ({
  inserts: [],
}));

const makeChain = (table) => {
  const c = {
    select: vi.fn(() => c),
    eq: vi.fn(() => c),
    in: vi.fn(() => c),
    ilike: vi.fn(() => c),
    is: vi.fn(() => c),
    or: vi.fn(() => c),
    limit: vi.fn(() => c),
    insert: vi.fn((payload) => {
      state.inserts.push({ table, payload });
      return {
        select: vi.fn(() => ({
          maybeSingle: vi.fn(async () => {
            if (table === 'poker_venues') return { data: { id: 8801 }, error: null };
            if (table === 'commander_subscriptions') return { data: { id: 'sub-8801' }, error: null };
            if (table === 'commander_venue_reward_rules') return { data: { venue_id: 8801 }, error: null };
            return { data: {}, error: null };
          }),
        })),
        then: (resolve) => resolve({ data: payload, error: null }),
      };
    }),
    update: vi.fn(() => c),
    delete: vi.fn(() => c),
    maybeSingle: vi.fn(async () => ({ data: null, error: null })),
    then: (resolve) => resolve({ data: [], error: null }),
  };
  return c;
};

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: vi.fn((table) => makeChain(table)),
    auth: {
      getUser: vi.fn(async () => ({ data: { user: { id: 'user-8801', email: 'owner@example.com' } }, error: null })),
      admin: {
        updateUserById: vi.fn(async () => ({ data: {}, error: null })),
      },
    },
  }),
}));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'test-service-key' }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/signupNetwork', () => ({ signupNetworkRefusal: async () => null }));
vi.mock('../../src/lib/commander/deskCustomizationWrite', () => ({ setDeskKey: async () => ({ error: null }) }));
vi.mock('../../src/lib/commander/billingRelay', () => ({ callBilling: async () => ({ ok: false, error: 'test' }) }));
vi.mock('../../src/lib/commander/phoneProof', () => ({ verifyPhoneProof: () => true }));

import handler, { registrationFieldError } from '../../pages/api/create-subscription';

const ROOT = join(__dirname, '..', '..');

function makeRes() {
  const res = {
    statusCode: 200,
    body: null,
    setHeader: vi.fn(),
    status: vi.fn(function (code) { res.statusCode = code; return res; }),
    json: vi.fn(function (payload) { res.body = payload; return res; }),
  };
  return res;
}

describe('Account setup Earned Venue Rewards opt-in & membership-plans gating', () => {
  beforeEach(() => {
    state.inserts.length = 0;
  });

  it('validates rewardsSetup in registrationFieldError and rejects bad thresholds before creation', async () => {
    expect(registrationFieldError({ rewardsSetup: { wantRewards: false } })).toBeNull();
    expect(registrationFieldError({
      rewardsSetup: { wantRewards: true, rules: buildRewardRulesFromTemplate('fast_track') },
    })).toBeNull();
    expect(registrationFieldError({
      rewardsSetup: {
        wantRewards: true,
        rules: { ...buildRewardRulesFromTemplate('fast_track'), gold_points: 500, platinum_points: 100 },
      },
    })).toMatch(/Earned Rewards/i);

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer tok', 'x-forwarded-for': '10.0.0.1' },
      body: {
        selectedTier: 'club',
        existingAccount: true,
        clubInfo: { name: 'Bad Rewards Club', city: 'Austin', state: 'TX' },
        ownerInfo: { name: 'Owner', email: 'owner@example.com', phone: '5125550101' },
        rewardsSetup: {
          wantRewards: true,
          rules: { ...buildRewardRulesFromTemplate('classic_club'), program_name: '   ' },
        },
      },
    };
    const res = makeRes();
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(state.inserts).toHaveLength(0);
  });

  it('does not insert commander_venue_reward_rules when owner declines rewards during setup', async () => {
    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer tok', 'x-forwarded-for': '10.0.0.2' },
      body: {
        selectedTier: 'club',
        existingAccount: true,
        clubInfo: { name: 'No Rewards Club', city: 'Austin', state: 'TX' },
        ownerInfo: { name: 'Owner', email: 'owner@example.com', phone: '5125550101' },
        rewardsSetup: { wantRewards: false },
      },
    };
    const res = makeRes();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.rewardsConfigured).toBe(false);
    expect(state.inserts.some((i) => i.table === 'commander_venue_reward_rules')).toBe(false);
  });

  it('persists customized template rules into commander_venue_reward_rules when owner opts in', async () => {
    const customRules = buildRewardRulesFromTemplate('social_home_game', {
      program_name: 'Friday Night Crew',
      gold_label: 'Regular',
      gold_points: 40,
      platinum_points: 90,
      vip_label: 'Champion',
      vip_points: 200,
    });
    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer tok', 'x-forwarded-for': '10.0.0.3' },
      body: {
        selectedTier: 'home_game',
        existingAccount: true,
        clubInfo: { name: 'Friday Night Club', city: 'Austin', state: 'TX' },
        ownerInfo: { name: 'Owner', email: 'owner@example.com', phone: '5125550101' },
        rewardsSetup: { wantRewards: true, rules: customRules },
      },
    };
    const res = makeRes();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.rewardsConfigured).toBe(true);
    const rewardInsert = state.inserts.find((i) => i.table === 'commander_venue_reward_rules');
    expect(rewardInsert).toBeDefined();
    expect(rewardInsert.payload).toMatchObject({
      venue_id: 8801,
      enabled: true,
      template_key: 'social_home_game',
      program_name: 'Friday Night Crew',
      gold_label: 'Regular',
      gold_points: 40,
      platinum_points: 90,
      vip_label: 'Champion',
      vip_points: 200,
    });
  });

  it('membership-plans.js hides Earned Venue Rewards until configured and register.js asks during setup', () => {
    const plansSrc = readFileSync(join(ROOT, 'pages/commander/membership-plans.js'), 'utf8');
    expect(plansSrc).toContain('hideUntilConfigured');
    const regSrc = readFileSync(join(ROOT, 'pages/commander/register.js'), 'utf8');
    expect(regSrc).toContain('data-register-rewards-choice="no"');
    expect(regSrc).toContain('data-register-rewards-choice="yes"');
    expect(regSrc).toContain('RewardProgramCustomizer');
    expect(regSrc).toContain('rewardsSetup');
  });
});
