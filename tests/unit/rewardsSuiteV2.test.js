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
import { isActivePaidMembership, resolveEffectiveMemberPerks, syncMemberTierMilestone } from '../../src/lib/commander/rewardTierEvents';
import { registrationFieldError } from '../../pages/api/create-subscription';
import { buildDigitalWalletPass } from '../../pages/api/members/loyalty-sync';
import {
  autoPrintMemberCard,
  buildMemberCardPrintHtml,
  buildMemberCardThermalPayload,
} from '../../src/lib/commander/memberCardPrint';
import { chooseSeatAward, seatRateComps } from '../../src/lib/commander/compRateEarning';
import { hourlyRateComp, sessionRateComp, tournamentRateComp } from '../../src/lib/commander/compRateRules';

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
    // Only the room's grace setting may be read (2026-12-14); with no grace window the plan is never looked up.
    expect(planQuerySpy).not.toHaveBeenCalledWith('commander_membership_plans');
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
    planQuerySpy.mockClear();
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

  it('forensic regression locks: HTML5 step bounds for all 5 templates, 3-tier save, cleared optionals, non-stacking comp rates, auto_comp_rate perks, demoted milestone suppression, and Print Station earned tier', async () => {
    // 1. Every pre-made template numeric field MUST satisfy RewardProgramCustomizer.jsx HTML5 step/min/max bounds
    //    (prevents native form validation from silently blocking Save Rewards Rules, e.g. 1.25 with step=0.1).
    const customizerSrc = read('src/components/commander/members/RewardProgramCustomizer.jsx');
    expect(customizerSrc).toContain('step={0.01}');
    expect(customizerSrc).not.toContain('step={0.1}');
    const isStepAligned = (val, min, max, step) => {
      if (!Number.isFinite(val) || val < min || val > max) return false;
      const steps = (val - min) / step;
      return Math.abs(Math.round(steps) - steps) < 1e-9;
    };
    for (const tpl of REWARD_TEMPLATES) {
      const r = tpl.rules;
      expect(isStepAligned(r.points_per_hour, 1, 10000, 1)).toBe(true);
      expect(isStepAligned(r.max_session_hours, 1, 72, 1)).toBe(true);
      expect(isStepAligned(r.promo_multiplier ?? 1, 1, 10, 0.01)).toBe(true);
      for (const mk of ['gold_comp_multiplier', 'platinum_comp_multiplier', 'vip_comp_multiplier', 'tier5_comp_multiplier']) {
        if (r[mk] !== undefined) {
          expect(isStepAligned(r[mk], 1, 10, 0.01)).toBe(true);
        }
      }
      for (const dk of ['gold_seat_discount_pct', 'platinum_seat_discount_pct', 'vip_seat_discount_pct', 'tier5_seat_discount_pct']) {
        if (r[dk] !== undefined) {
          expect(isStepAligned(r[dk], 0, 100, 1)).toBe(true);
        }
      }
    }

    // 2. 3-tier program must NOT deadlock when platinum_points >= hidden vip_points,
    //    while 4-tier mode still strictly requires platinum_points < vip_points.
    const threeTier = parseRewardRules({
      ...DEFAULT_REWARD_RULES,
      tier_count: 3,
      gold_points: 200,
      platinum_points: 600,
      vip_points: 500,
    });
    expect(threeTier).not.toBeNull();
    expect(threeTier.tier_count).toBe(3);
    expect(parseRewardRules({
      ...DEFAULT_REWARD_RULES,
      tier_count: 4,
      gold_points: 200,
      platinum_points: 600,
      vip_points: 500,
    })).toBeNull();

    // 3. Clearing optional numeric inputs resets to neutral defaults (0 / 1) instead of silently preserving stale DB values.
    const clearedPayload = buildRewardRulesPayload({
      ...DEFAULT_REWARD_RULES,
      points_per_tournament: '',
      promo_multiplier: '',
      gold_comp_multiplier: '',
      gold_seat_discount_pct: '',
    });
    expect(clearedPayload.points_per_tournament).toBe(0);
    expect(clearedPayload.promo_multiplier).toBe(1);
    expect(clearedPayload.gold_comp_multiplier).toBe(1);
    expect(clearedPayload.gold_seat_discount_pct).toBe(0);

    // Disabled paid memberships skips stale price validation.
    expect(validateMembershipPlansSetup({ paidMembershipsEnabled: false, prices: { monthly: -99 } })).toBeNull();

    // 4. Comp Rate + Tier Comp Multiplier MUST be strictly non-stacking and preserve multiplier { value, label } shape.
    const rate = {
      id: 'rate-1',
      name: 'Standard Hourly',
      rate_type: 'hourly',
      comp_value: 2,
      per_unit: 1,
      weekday_multiplier: 1,
      weekend_multiplier: 1.5,
      vip_multiplier: 1.5,
      happy_hour_multiplier: 1,
      is_active: true,
    };
    const weekendCtx = {
      minutes: 120,
      startedAt: '2026-12-12T18:00:00Z', // Saturday
      timeZone: 'America/Chicago',
      memberTier: 'standard',
      tierCompMultiplier: 2,
    };
    const hourlyRes = hourlyRateComp([rate], weekendCtx);
    // 2 hrs * $2/hr * max(1.5 weekend, 2.0 tier) = $8.00 (NEVER $12.00 double-stacked!)
    expect(hourlyRes.amount).toBe(8);
    expect(hourlyRes.multiplier).toEqual({ value: 2, label: 'Tier' });

    // When Weekend multiplier (2.5x) > Tier multiplier (2.0x), Weekend wins cleanly.
    const weekendWins = hourlyRateComp([{ ...rate, weekend_multiplier: 2.5 }], weekendCtx);
    expect(weekendWins.amount).toBe(10);
    expect(weekendWins.multiplier).toEqual({ value: 2.5, label: 'Weekend' });

    // Session and Tournament rates also apply tierCompMultiplier without stacking.
    const sessionRes = sessionRateComp(
      [{ ...rate, rate_type: 'session', comp_value: 10, weekend_multiplier: 1.5 }],
      weekendCtx
    );
    expect(sessionRes.amount).toBe(20);
    expect(sessionRes.multiplier).toEqual({ value: 2, label: 'Tier' });

    const tourneyRes = tournamentRateComp(
      [{ ...rate, rate_type: 'tournament', comp_value: 5, weekend_multiplier: 1.5 }],
      { gameType: 'nlh', startedAt: weekendCtx.startedAt, timeZone: 'America/Chicago', tierCompMultiplier: 2 }
    );
    expect(tourneyRes.amount).toBe(10);
    expect(tourneyRes.multiplier).toEqual({ value: 2, label: 'Tier' });

    // 5. Auto-Comp-Rate rooms (zero commander_comp_rates rows) still resolve tierCompMultiplier in seatRateComps.
    const autoOnlyDb = {
      from: (table) => {
        const b = {
          select: () => b,
          eq: () => b,
          in: () => b,
          limit: () => b,
          maybeSingle: async () => {
            if (table === 'commander_venue_settings') return { data: { automation_paused: false }, error: null };
            if (table === 'commander_venue_reward_rules') return { data: { enabled: true }, error: null };
            return { data: null, error: null };
          },
          then: (resolve) => Promise.resolve({ data: [], error: null }).then(resolve),
        };
        return b;
      },
      rpc: vi.fn(async (name) => {
        if (name === 'commander_member_play_rewards') {
          return {
            data: { configured: true, enabled: true, tier: 'VIP', tier_label: 'VIP', comp_multiplier: 1.75 },
            error: null,
          };
        }
        return { data: null, error: null };
      }),
    };
    const autoRateComps = await seatRateComps(
      autoOnlyDb,
      { id: 'sess-1', venue_id: 41, member_id: '10000000-0000-4000-8000-000000000001', started_at: '2026-12-12T18:00:00Z' },
      120
    );
    expect(autoRateComps.tierCompMultiplier).toBe(1.75);
    expect(chooseSeatAward(autoRateComps, 2, 120).amount).toBe(7);

    // 6. Demoted / Standard members must NEVER see stale unacknowledged tier-up banners;
    //    active higher tiers filter strictly by current new_tier.
    const readEqCalls = [];
    const milestoneDb = {
      from: () => {
        const b = {
          upsert: vi.fn(async () => ({ error: null })),
          select: () => b,
          eq: (col, val) => { readEqCalls.push([col, val]); return b; },
          is: () => b,
          gte: () => b,
          order: () => b,
          limit: async () => ({ data: [{ id: 'ev-gold', new_tier: 'Gold' }], error: null }),
        };
        return b;
      },
    };
    const stdBanner = await syncMemberTierMilestone(milestoneDb, {
      venueId: 41,
      memberId: '10000000-0000-4000-8000-000000000001',
      earned: { configured: true, enabled: true, tier: 'Standard', tier_label: 'Standard', points: 0, cadence_bucket: '2026' },
    });
    expect(stdBanner).toBeNull();
    expect(readEqCalls).toHaveLength(0);

    const goldBanner = await syncMemberTierMilestone(milestoneDb, {
      venueId: 41,
      memberId: '10000000-0000-4000-8000-000000000001',
      earned: { configured: true, enabled: true, tier: 'Gold', tier_label: 'Gold', points: 120, cadence_bucket: '2026' },
    });
    expect(goldBanner?.id).toBe('ev-gold');
    expect(readEqCalls).toContainEqual(['new_tier', 'Gold']);

    // 7. autoPrintMemberCard forwards resolved earned_tier_label to Print Station queueFn.
    let queuedPayload = null;
    const printRes = await autoPrintMemberCard(
      {
        first_name: 'Alex',
        last_name: 'Rivera',
        member_number: 'CLUB-1001',
        membership_tier: 'monthly',
        earned_tier_label: 'Legend',
        qr_code: 'CMD-41-ABCDEF12',
      },
      {
        mode: 'print_station',
        venueName: 'River Card Club',
        queueFn: async (job) => { queuedPayload = job; return true; },
      }
    );
    expect(printRes.printed).toBe(true);
    expect(printRes.method).toBe('print_station');
    expect(queuedPayload.membership_tier).toBe('MONTHLY · LEGEND');

    // 8. Connected source-wiring guards across billing, waitlist, kiosk, modals, settings, and check-in.
    expect(read('pages/api/time-billing/sessions/[id]/stop.js')).toContain('seat_fee_discount_pct >= 100');
    expect(read('pages/api/close-day.js')).toContain('seat_fee_discount_pct >= 100');
    expect(read('pages/api/waitlist/index.js')).toContain("r.status === 'waiting' && Number(r.position) >= normNextPos");
    expect(read('pages/api/waitlist/index.js')).toContain(".eq('user_id', effectivePlayerId.trim())");
    expect(read('pages/api/checkin/self.js')).toContain('!isRestricted');
    expect(read('src/components/commander/kiosk/KioskAccountPanel.jsx')).toContain('data-stat={statKey}');
    expect(read('styles/commander-player-kiosk.css')).toContain('[data-stat="visit"]');
    expect(read('src/components/commander/members/VenueRewardsModals.jsx')).toContain('rulesKey');
    expect(read('src/components/commander/members/VenueRewardsModals.jsx')).toContain('afterprint');
    expect(read('src/components/commander/members/VenueRewardsModals.jsx')).toContain('requiresManagerPin');
    expect(read('pages/commander/membership-plans.js')).toContain('paid-memberships-disabled-banner');
    expect(read('pages/commander/membership-plans.js')).toContain('Price History');
    expect(read('pages/commander/kiosk.js')).toContain('data-kiosk-mode="renew_guide"');
    expect(read('src/components/commander/settings/SettingsBillingPanel.jsx')).toContain('venueName={venueName}');
    expect(read('pages/commander/settings.js')).toContain('venueName={venueProfile?.name');
    expect(read('src/components/commander/members/LoyaltyWalletPassCard.jsx')).toContain('wallet-pass-venue-rewards-row');

    // 9. Rules-of-Hooks guard: candidateValidated useMemo MUST execute BEFORE early hideUntilConfigured return
    //    (prevents React Error #310 crash on /commander/membership-plans when rewards load asynchronously).
    const venueRewardsSrc = read('src/components/commander/members/VenueRewards.jsx');
    const memoIdx = venueRewardsSrc.indexOf('const candidateValidated = useMemo(');
    const hideReturnIdx = venueRewardsSrc.indexOf('if (hideUntilConfigured)');
    expect(memoIdx).toBeGreaterThan(-1);
    expect(hideReturnIdx).toBeGreaterThan(memoIdx);
  });
});
