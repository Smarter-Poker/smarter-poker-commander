import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REWARD_RULES, isEarnedRewardPlan, parseRewardRules, REWARD_TIERS, STANDARD_MEMBERSHIP_PERIODS,
} from '../../src/lib/commander/venueRewards';
import { pricedMembershipTiers } from '../../src/components/commander/cashier/cashierUtils';

describe('venue rewards and paid membership boundary', () => {
  it('reserves rewards labels and aliases independently of access periods', () => {
    expect(REWARD_TIERS).toEqual(['Standard', 'Gold', 'Platinum', 'VIP']);
    for (const tier of ['standard', 'GOLD', 'platinum-rewards', 'vip_membership_plan']) {
      expect(isEarnedRewardPlan({ tier })).toBe(true);
    }
    expect(isEarnedRewardPlan({ tier: 'special', name: ' Platinum Membership ' })).toBe(true);
    for (const tier of STANDARD_MEMBERSHIP_PERIODS) {
      expect(isEarnedRewardPlan({ tier })).toBe(false);
    }
    expect(isEarnedRewardPlan({ name: 'Weekend Pass' })).toBe(false);
  });

  it('requires distinct ascending thresholds and an integer hourly rate', () => {
    expect(parseRewardRules({ ...DEFAULT_REWARD_RULES, unexpected: 'ignored' })).toEqual(DEFAULT_REWARD_RULES);
    for (const invalid of [
      { enabled: 1 }, { points_per_hour: '10' }, { points_per_hour: 0 },
      { points_per_hour: 1.25 }, { points_per_hour: 10001 }, { gold_points: 250 },
      { platinum_points: 501 }, { vip_points: 1000000001 },
    ]) expect(parseRewardRules({ ...DEFAULT_REWARD_RULES, ...invalid })).toBeNull();
  });

  it('never offers a legacy status row in the cash sale selector', () => {
    const plans = [
      { id: 'legacy', tier: 'vip', name: 'VIP', price_monthly: 50 },
      { id: 'custom', tier: 'unrelated', name: 'Gold Membership', price_weekly: 20 },
      { id: 'paid', tier: 'weekly', name: 'Weekly Membership', price_weekly: 10 },
    ];
    expect(pricedMembershipTiers(plans).map((p) => p.planId)).toEqual(['paid']);
  });
});
