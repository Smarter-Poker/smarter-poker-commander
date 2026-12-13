import { describe, expect, it, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_MEMBERSHIP_PLAN_PRICES,
  DEFAULT_REWARD_RULES,
  REWARD_TEMPLATES,
  buildDefaultMembershipPlans,
  buildRewardRulesFromTemplate,
  buildRewardRulesPayload,
  computeHoursRequired,
  getActiveRewardTierFields,
  parseRewardRules,
  validateMembershipPlansSetup,
} from '../../src/lib/commander/venueRewards';
import { isActivePaidMembership, resolveEffectiveMemberPerks } from '../../src/lib/commander/rewardTierEvents';
import { registrationFieldError } from '../../pages/api/create-subscription';
import { buildDigitalWalletPass } from '../../pages/api/members/loyalty-sync';
import {
  buildMemberCardPrintHtml,
  buildMemberCardThermalPayload,
} from '../../src/lib/commander/memberCardPrint';
import { chooseSeatAward } from '../../src/lib/commander/compRateEarning';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('Rewards & Membership Plans Enhancement Suite v2 — Domain & Pure Helpers', () => {
  it('supports 3-5 tiers, approved accent colors, structured perks, cadences, tournament points, and promo multipliers', () => {
    expect(getActiveRewardTierFields(3).map((f) => f.tier)).toEqual(['Standard', 'Gold', 'Platinum']);
    expect(getActiveRewardTierFields(4).map((f) => f.tier)).toEqual(['Standard', 'Gold', 'Platinum', 'VIP']);
    expect(getActiveRewardTierFields(5).map((f) => f.tier)).toEqual(['Standard', 'Gold', 'Platinum', 'VIP', 'Tier5']);

    expect(computeHoursRequired(100, 10, 1)).toBe(10);
    expect(computeHoursRequired(100, 10, 2)).toBe(5);
    expect(computeHoursRequired(25, 10, 1)).toBe(2.5);
    expect(computeHoursRequired(0, 10, 1)).toBeNull();

    const fiveTier = buildRewardRulesFromTemplate('high_stakes_elite', {
      tier_count: 5,
      tier5_label: 'Black Diamond',
      tier5_points: 8000,
      tier5_comp_multiplier: 3,
      tier5_seat_discount_pct: 40,
      tier5_priority_waitlist: true,
      reset_cadence: 'quarterly',
      points_per_tournament: 35,
      promo_multiplier: 2,
      promo_multiplier_label: 'Double Points Weekend',
      publish_on_public_page: true,
    });
    const parsed = parseRewardRules(buildRewardRulesPayload(fiveTier));
    expect(parsed).toMatchObject({
      tier_count: 5,
      tier5_label: 'Black Diamond',
      tier5_points: 8000,
      tier5_comp_multiplier: 3,
      tier5_seat_discount_pct: 40,
      tier5_priority_waitlist: true,
      reset_cadence: 'quarterly',
      points_per_tournament: 35,
      promo_multiplier: 2,
      promo_multiplier_label: 'Double Points Weekend',
      publish_on_public_page: true,
    });

    // Rejects invalid v2 bounds.
    for (const bad of [
      { tier_count: 2 },
      { tier_count: 6 },
      { tier_count: 5, vip_points: 1000, tier5_points: 900 },
      { reset_cadence: 'weekly' },
      { points_per_tournament: -1 },
      { promo_multiplier: 0.5 },
      { promo_multiplier: 11 },
      { gold_comp_multiplier: 0.9 },
      { vip_seat_discount_pct: 101 },
      { gold_color: 'not-a-hex' },
    ]) {
      expect(parseRewardRules({ ...DEFAULT_REWARD_RULES, ...bad })).toBeNull();
    }

    // All 5 templates remain valid round-trip.
    expect(REWARD_TEMPLATES).toHaveLength(5);
    for (const tpl of REWARD_TEMPLATES) {
      expect(parseRewardRules(tpl.rules)).toEqual(tpl.rules);
    }
  });

  it('builds default membership plans with $30 monthly default and validates setup overrides', () => {
    expect(DEFAULT_MEMBERSHIP_PLAN_PRICES.monthly).toBe(30);
    const seeded = buildDefaultMembershipPlans(42, { monthly: 45, yearly: 399 });
    expect(seeded).toHaveLength(4);
    expect(seeded.find((p) => p.tier === 'daily').price_daily).toBe(5);
    expect(seeded.find((p) => p.tier === 'monthly').price_monthly).toBe(45);
    expect(seeded.find((p) => p.tier === 'yearly').price_yearly).toBe(399);

    expect(validateMembershipPlansSetup({ paidMembershipsEnabled: false })).toBeNull();
    expect(validateMembershipPlansSetup({ paidMembershipsEnabled: true, prices: { monthly: 35 } })).toBeNull();
    expect(validateMembershipPlansSetup({ paidMembershipsEnabled: 'yes' })).toMatch(/Paid Memberships/i);
    expect(validateMembershipPlansSetup({ paidMembershipsEnabled: true, prices: { monthly: -5 } })).toMatch(/Between 0/i);
  });

  it('resolves non-stacking member perks (highest of earned tier vs active unexpired paid plan) and denies expired/inactive/pending paid members', async () => {
    const futureExpiry = new Date(Date.now() + 86400 * 1000 * 15).toISOString();
    const pastExpiry = new Date(Date.now() - 86400 * 1000 * 2).toISOString();

    expect(isActivePaidMembership({
      membership_tier: 'monthly',
      membership_status: 'active',
      membership_active: true,
      membership_expires: futureExpiry,
    })).toBe(true);
    expect(isActivePaidMembership({
      membership_tier: 'daily',
      membership_status: 'active',
      membership_active: true,
      membership_expires: pastExpiry,
    })).toBe(false);
    expect(isActivePaidMembership({
      membership_tier: 'monthly',
      membership_status: 'expired',
      membership_active: false,
      membership_expires: futureExpiry,
    })).toBe(false);
    expect(isActivePaidMembership({
      membership_tier: 'monthly',
      membership_status: 'inactive',
      membership_expires: futureExpiry,
    })).toBe(false);
    expect(isActivePaidMembership({
      membership_tier: 'monthly',
      membership_status: 'active',
      membership_expires: null,
    })).toBe(false);

    const planQuerySpy = vi.fn(() => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'plan-1',
                  tier: 'monthly',
                  name: 'Monthly Membership',
                  comp_multiplier: 2.0,
                  seat_fee_discount_pct: 10,
                  priority_waitlist: false,
                  is_active: true,
                },
                error: null,
              }),
            }),
          }),
        }),
      }),
    }));
    const dbEnabled = {
      rpc: vi.fn(async () => ({
        data: {
          configured: true,
          enabled: true,
          tier: 'Platinum',
          tier_label: 'Master',
          comp_multiplier: 1.5,
          seat_fee_discount_pct: 20,
          priority_waitlist: true,
        },
        error: null,
      })),
      from: planQuerySpy,
    };
    const perks = await resolveEffectiveMemberPerks(dbEnabled, {
      venueId: 10,
      memberId: '10000000-0000-4000-8000-000000000001',
      member: {
        membership_tier: 'monthly',
        membership_status: 'active',
        membership_active: true,
        membership_expires: futureExpiry,
      },
    });
    // Comp multiplier from active paid plan (2.0 > 1.5); seat discount & priority waitlist from earned tier (20 > 10, true).
    expect(perks.comp_multiplier).toBe(2);
    expect(perks.seat_fee_discount_pct).toBe(20);
    expect(perks.priority_waitlist).toBe(true);
    expect(planQuerySpy).toHaveBeenCalledWith('commander_membership_plans');

    // Expired daily/monthly pass holder must NOT receive paid plan perks (still receives earned play rewards).
    planQuerySpy.mockClear();
    const expiredPerks = await resolveEffectiveMemberPerks(dbEnabled, {
      venueId: 10,
      memberId: '10000000-0000-4000-8000-000000000001',
      member: {
        membership_tier: 'monthly',
        membership_status: 'active',
        membership_active: true,
        membership_expires: pastExpiry,
      },
    });
    expect(planQuerySpy).not.toHaveBeenCalled();
    expect(expiredPerks.paid_plan).toBeNull();
    expect(expiredPerks.comp_multiplier).toBe(1.5);
    expect(expiredPerks.seat_fee_discount_pct).toBe(20);

    // Pending-kiosk / inactive member with disabled rewards gets neutral defaults (zero paid perks).
    const dbDisabledWithPlan = {
      rpc: vi.fn(async () => ({
        data: { configured: false, enabled: false, comp_multiplier: 3, seat_fee_discount_pct: 50, priority_waitlist: true },
        error: null,
      })),
      from: planQuerySpy,
    };
    const pendingNeutral = await resolveEffectiveMemberPerks(dbDisabledWithPlan, {
      venueId: 10,
      memberId: '10000000-0000-4000-8000-000000000001',
      member: {
        membership_tier: 'monthly',
        membership_status: 'expired',
        membership_active: false,
        membership_expires: futureExpiry,
      },
    });
    expect(planQuerySpy).not.toHaveBeenCalled();
    expect(pendingNeutral.comp_multiplier).toBe(1);
    expect(pendingNeutral.seat_fee_discount_pct).toBe(0);
    expect(pendingNeutral.priority_waitlist).toBe(false);

    // Comp award honors tierCompMultiplier on auto rakeback without changing default 1x behavior.
    expect(chooseSeatAward({ error: null, hourly: null, tierCompMultiplier: 1.5 }, 2, 120).amount).toBe(6);
    expect(chooseSeatAward({ error: null, hourly: null }, 2, 120).amount).toBe(4);

    // Disabled rewards + earned-tier-only member contributes zero perks.
    const dbDisabled = {
      rpc: vi.fn(async () => ({
        data: { configured: false, enabled: false, comp_multiplier: 3, seat_fee_discount_pct: 50, priority_waitlist: true },
        error: null,
      })),
    };
    const neutral = await resolveEffectiveMemberPerks(dbDisabled, {
      venueId: 10,
      memberId: '10000000-0000-4000-8000-000000000001',
      member: {
        membership_tier: 'standard',
        membership_status: 'active',
        membership_expires: futureExpiry,
      },
    });
    expect(neutral.comp_multiplier).toBe(1);
    expect(neutral.seat_fee_discount_pct).toBe(0);
    expect(neutral.priority_waitlist).toBe(false);
  });

  it('syncs custom earned tier into Digital Wallet Pass and Printed Member Card when enabled, and omits when unconfigured', () => {
    const member = {
      id: '10000000-0000-4000-8000-000000000001',
      first_name: 'Alex',
      last_name: 'Rivera',
      member_number: 'CLUB-1001',
      membership_tier: 'monthly',
      qr_code: 'CMD-41-ABCDEF12',
      email: 'alex@example.com',
      phone: '5125550199',
    };
    const venue = { id: 41, name: 'River Card Club', city: 'Austin', state: 'TX' };

    const passWithout = buildDigitalWalletPass({ member, venue });
    expect(passWithout.venueRewardsTier).toBeUndefined();

    const passWith = buildDigitalWalletPass({
      member,
      venue,
      earnedRewards: { configured: true, enabled: true, program_name: 'Grinders Club', tier_label: 'Legend', points: 1620 },
    });
    expect(passWith.venueRewardsProgram).toBe('Grinders Club');
    expect(passWith.venueRewardsTier).toBe('Legend');
    expect(passWith.venueRewardsPoints).toBe(1620);
    // Strict zero-PII invariant preserved.
    const serialized = JSON.stringify(passWith);
    expect(serialized).not.toContain('alex@example.com');
    expect(serialized).not.toContain('5125550199');

    const htmlDefault = buildMemberCardPrintHtml(member, { venueName: 'River Card Club' });
    expect(htmlDefault).toContain('>MONTHLY<');
    const htmlWithEarned = buildMemberCardPrintHtml({ ...member, earned_tier_label: 'Legend' }, { venueName: 'River Card Club' });
    expect(htmlWithEarned).toContain('MONTHLY · LEGEND');
    const thermalWithEarned = buildMemberCardThermalPayload({ ...member, earned_tier_label: 'Legend' }, { venueName: 'River Card Club' });
    expect(thermalWithEarned.subtitle).toBe('MONTHLY · LEGEND');
  });
});

describe('Rewards & Membership Plans Enhancement Suite v2 — API Route Security & Behavior', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('source contracts: real ISO QR in membership-plans, Kiosk/TV/My-Promos/Check-In/Public wiring, zero em-dashes', () => {
    const plansSrc = read('pages/commander/membership-plans.js');
    expect(plansSrc).toContain("import QRCode from 'qrcode'");
    expect(plansSrc).toContain('QRCode.create(');
    expect(plansSrc).not.toContain('2166136261'); // Decorative FNV hash completely gone
    expect(plansSrc).toContain('Download QR PNG');
    expect(plansSrc).toContain('Print Counter Tent');
    expect(plansSrc).toContain('grandfather_existing');
    expect(plansSrc).toContain('publish_membership_plans');
    expect(plansSrc).toContain('paid_memberships_enabled');
    expect(plansSrc).not.toContain('window.open(');

    const kioskSrc = read('src/components/commander/kiosk/KioskAccountPanel.jsx');
    expect(kioskSrc).toContain('rewardsHidden');
    expect(kioskSrc).toContain('kiosk-earned-rewards-summary');

    const customizerSrc = read('src/components/commander/members/RewardProgramCustomizer.jsx');
    expect(customizerSrc).toContain('Reset To Template Defaults');
    expect(customizerSrc).toContain('SdSwatchPicker');
    expect(customizerSrc).toContain('computeHoursRequired');
    expect(customizerSrc).toContain('rewards-member-card-preview');

    const modalsSrc = read('src/components/commander/members/VenueRewardsModals.jsx');
    expect(modalsSrc).toContain('id="rewards-lobby-poster"');
    expect(modalsSrc).toContain('id="rewards-impact-preview"');
    expect(modalsSrc).toContain('id="member-reward-adjustment"');
    expect(modalsSrc).toContain("pin_code: pin.trim(), purpose: 'override'");
    expect(modalsSrc).toContain('!pinPayload.valid');
    expect(modalsSrc).not.toContain('window.open(');

    const waitlistSrc = read('pages/api/waitlist/index.js');
    expect(waitlistSrc).toContain('notes.replace(/\\[PRIORITY\\]/gi');
    expect(waitlistSrc).toContain('[SOURCE:${signup_method}] ${finalNotes}');

    expect(registrationFieldError({ rewardsSetup: 'invalid' })).toMatch(/Earned Rewards/i);
    expect(registrationFieldError({ membershipPlansSetup: 123 })).toMatch(/Membership Plans/i);

    const promoTvSrc = read('pages/commander/displays/promotions.js');
    expect(promoTvSrc).toContain('useVenueRewardsLadder');
    expect(promoTvSrc).toContain('TvRewardsLadderSlide');

    const combinedTvSrc = read('pages/commander/displays/combined.js');
    expect(combinedTvSrc).toContain('useVenueRewardsLadder');
    expect(combinedTvSrc).toContain('TvRewardsLadderSlide');

    const myPromosSrc = read('pages/commander/my-promos.js');
    expect(myPromosSrc).toContain('venue-earned-rewards-card-');
    expect(myPromosSrc).not.toContain('\u2014');
    expect(myPromosSrc).not.toContain('\u2013');

    const checkinSrc = read('pages/commander/check-in/[code].js');
    expect(checkinSrc).toContain('checkin-tier-up-banner');

    const publicRewardsPage = read('pages/commander/rewards/[venueId].js');
    expect(publicRewardsPage).toContain('/api/commander/memberships/public-rewards');
    expect(publicRewardsPage).not.toContain('\u2014');

    const publicOfferingsApi = read('pages/api/public/venue-offerings.js');
    expect(publicOfferingsApi).toContain('publish_membership_plans');
    expect(publicOfferingsApi).toContain('publish_on_public_page');
    expect(publicOfferingsApi).not.toContain('active_member_count');

    const regSrc = read('pages/commander/register.js');
    expect(regSrc).toContain('data-register-paid-plans-choice="no"');
    expect(regSrc).toContain('data-register-paid-plans-choice="yes"');
    expect(regSrc).toContain('membershipPlansSetup');
  });
});
