import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REWARD_RULES,
  REWARD_TEMPLATES,
  REWARD_TIERS,
  STANDARD_MEMBERSHIP_PERIODS,
  buildRewardRulesFromTemplate,
  buildRewardRulesPayload,
  isEarnedRewardPlan,
  parseRewardRules,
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

  it('defaults to opt-in disabled and ships 5 valid customizable pre-made templates', () => {
    expect(DEFAULT_REWARD_RULES.enabled).toBe(false);
    expect(REWARD_TEMPLATES).toHaveLength(5);
    const keys = new Set(REWARD_TEMPLATES.map((t) => t.key));
    expect(keys.size).toBe(5);
    for (const tpl of REWARD_TEMPLATES) {
      expect(tpl.title.length).toBeGreaterThan(0);
      expect(tpl.subtitle.length).toBeGreaterThan(0);
      const parsed = parseRewardRules(tpl.rules);
      expect(parsed).toEqual(tpl.rules);
      expect(parsed.enabled).toBe(true);
    }

    const custom = buildRewardRulesFromTemplate('grinders_club', {
      program_name: 'House Loyalty Custom',
      points_per_hour: 18,
      gold_label: 'All-Star',
      gold_points: 180,
      platinum_label: 'Ace',
      platinum_points: 540,
      vip_label: 'Founder',
      vip_points: 1200,
      vip_perk: 'Reserved Seat And Free Dinner',
      max_session_hours: 14,
    });
    expect(parseRewardRules(buildRewardRulesPayload(custom))).toMatchObject({
      enabled: true,
      template_key: 'grinders_club',
      program_name: 'House Loyalty Custom',
      points_per_hour: 18,
      gold_label: 'All-Star',
      gold_points: 180,
      platinum_label: 'Ace',
      platinum_points: 540,
      vip_label: 'Founder',
      vip_points: 1200,
      vip_perk: 'Reserved Seat And Free Dinner',
      max_session_hours: 14,
    });
  });

  it('requires distinct ascending thresholds, valid custom text bounds, and an integer hourly rate', () => {
    expect(parseRewardRules({ ...DEFAULT_REWARD_RULES, unexpected: 'ignored' })).toEqual(DEFAULT_REWARD_RULES);
    for (const invalid of [
      { enabled: 1 }, { points_per_hour: '10' }, { points_per_hour: 0 },
      { points_per_hour: 1.25 }, { points_per_hour: 10001 }, { gold_points: 250 },
      { platinum_points: 501 }, { vip_points: 1000000001 },
      { max_session_hours: 0 }, { max_session_hours: 73 }, { max_session_hours: 7.5 }, { max_session_hours: '24' },
      { program_name: '   ' }, { program_name: 'x'.repeat(81) },
      { gold_label: '' }, { vip_label: 'x'.repeat(41) },
      { vip_perk: 'x'.repeat(121) }, { template_key: 'bad key!' },
    ]) expect(parseRewardRules({ ...DEFAULT_REWARD_RULES, ...invalid })).toBeNull();
    const { max_session_hours: _cap, ...beforeTheCapExisted } = DEFAULT_REWARD_RULES;
    expect(parseRewardRules(beforeTheCapExisted)).toEqual(beforeTheCapExisted);
    expect(parseRewardRules({ ...DEFAULT_REWARD_RULES, max_session_hours: 72 }).max_session_hours).toBe(72);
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
