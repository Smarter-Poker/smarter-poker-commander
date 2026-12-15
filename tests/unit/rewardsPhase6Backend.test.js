import { describe, it, expect } from 'vitest';
import { isStaffSelfDealing } from '../../src/lib/commander/selfDealingGuard';
import { computeTournamentFeeDiscount } from '../../src/lib/commander/tournamentDiscount';
import { cleanDisplayNotes } from '../../src/lib/commander/waitlistDisplayNotes';
import {
  seatDiscountCostByTier,
  compMultiplierCostByTier,
  detectGhostClockAnomalies,
  summarizeTax1099Fmv,
  computePromoWindowRoi,
} from '../../src/lib/commander/rewardsEconomics';
import { buildAccountingJournalLines } from '../../src/lib/commander/accountingExport';
import { parseLoyaltySettings, parseStoreItem } from '../../src/lib/commander/loyaltyRules';
import { normalizeScheduledReports } from '../../src/lib/commander/scheduledReportsConfig';
import {
  buildBilingualRewardVoucherHtml,
  buildLobbyRewardsQrPosterHtml,
} from '../../src/lib/commander/receiptTemplates';

describe('Phase 6 Rewards & Membership Backend Helpers', () => {
  it('blocks staff self-dealing by member_id, user_id, email, or phone', () => {
    const staff = { id: 's1', member_id: 'm1', user_id: 'u1', email: 'Boss@Club.com', phone: '(512) 555-0199' };
    expect(isStaffSelfDealing(staff, { id: 'm1' })).toBe(true);
    expect(isStaffSelfDealing(staff, { id: 'm2', user_id: 'u1' })).toBe(true);
    expect(isStaffSelfDealing(staff, { id: 'm2', email: 'boss@club.com' })).toBe(true);
    expect(isStaffSelfDealing(staff, { id: 'm2', phone: '+15125550199' })).toBe(true);
    expect(isStaffSelfDealing(staff, { id: 'm2', user_id: 'u2', email: 'other@club.com', phone: '5125550100' })).toBe(false);
  });

  it('applies tournament_discount_pct strictly to house fee without reducing prize pool', () => {
    const res = computeTournamentFeeDiscount(40, 25);
    expect(res.applied_tournament_discount_pct).toBe(25);
    expect(res.applied_tournament_discount_amount).toBe(10);
    expect(res.discounted_fee).toBe(30);
    expect(computeTournamentFeeDiscount(0, 50).applied_tournament_discount_amount).toBe(0);
  });

  it('strips [PRIORITY] machine tag in cleanDisplayNotes', () => {
    expect(cleanDisplayNotes('[PRIORITY] Wants seat 4')).toBe('Wants seat 4');
    expect(cleanDisplayNotes('[SOURCE:kiosk] [PRIORITY]')).toBe('');
  });

  it('prefers exact snapshotted applied_seat_discount_pct and applied_comp_multiplier', () => {
    const seatRows = seatDiscountCostByTier(
      [{ membership_tier: 'monthly', total_charge: 80, applied_seat_discount_pct: 20 }],
      [{ tier: 'monthly', seat_fee_discount_pct: 10 }]
    );
    expect(seatRows[0].exact_sessions).toBe(1);
    expect(seatRows[0].estimated_discount).toBe(20);

    const compRows = compMultiplierCostByTier(
      [{ member_id: 'm1', type: 'award', amount: 30, applied_comp_multiplier: 3 }],
      { m1: { membership_tier: 'monthly' } },
      [{ tier: 'monthly', comp_multiplier: 1.5 }]
    );
    expect(compRows[0].exact_awards).toBe(1);
    expect(compRows[0].estimated_extra).toBe(20);
  });

  it('detects ghost-clock sessions on closed tables', () => {
    const flags = detectGhostClockAnomalies(
      [
        { id: 's1', member_id: 'm1', table_number: 7, duration_minutes: 150, started_at: '2026-12-14T10:00:00Z' },
        { id: 's2', member_id: 'm2', table_number: 2, duration_minutes: 150, started_at: '2026-12-14T10:00:00Z' },
      ],
      new Set([7])
    );
    expect(flags).toHaveLength(1);
    expect(flags[0].kind).toBe('ghost_clock_session');
    expect(flags[0].severity).toBe('high');
  });

  it('aggregates calendar-year 1099-MISC FMV and excludes voided redemptions', () => {
    const year = 2026;
    const summary = summarizeTax1099Fmv([
      { member_id: 'm1', fair_market_value_usd: 400, created_at: '2026-03-01T00:00:00Z', voided_at: null },
      { member_id: 'm1', fair_market_value_usd: 250, created_at: '2026-06-01T00:00:00Z', voided_at: null },
      { member_id: 'm1', fair_market_value_usd: 500, created_at: '2026-07-01T00:00:00Z', voided_at: '2026-07-02T00:00:00Z' },
      { member_id: 'm2', fair_market_value_usd: 150, created_at: '2026-04-01T00:00:00Z', voided_at: null },
    ], year);
    expect(summary.members_over_600).toBe(1);
    expect(summary.total_fmv_usd).toBe(800);
    expect(summary.members[0]).toMatchObject({ member_id: 'm1', total_fmv_usd: 650, requires_1099: true });
  });

  it('computes promo window incremental ROI lift', () => {
    const roi = computePromoWindowRoi(
      [
        { member_id: 'm1', started_at: '2026-12-14T11:00:00Z', duration_minutes: 240 }, // Monday 11:00 UTC (in promo)
        { member_id: 'm2', started_at: '2026-12-14T20:00:00Z', duration_minutes: 120 }, // Monday 20:00 UTC (baseline)
      ],
      [{ days: [1], start: '10:00', end: '14:00', multiplier: 2 }]
    );
    expect(roi.promo_sessions).toBe(1);
    expect(roi.baseline_sessions).toBe(1);
    expect(roi.avg_session_lift_pct).toBe(100);
  });

  it('keeps accounting journal balanced with deferred membership revenue and rewards store FMV', () => {
    const lines = buildAccountingJournalLines({
      date: '2026-12-14',
      membership_revenue: 300,
      deferred_membership_revenue: 199,
      rewards_store_fmv: 75.5,
    });
    const debits = Math.round(lines.reduce((s, l) => s + l.debit, 0) * 100);
    const credits = Math.round(lines.reduce((s, l) => s + l.credit, 0) * 100);
    expect(debits).toBe(credits);
    expect(lines.some((l) => l.account_key === 'deferredMembershipRevenue')).toBe(true);
    expect(lines.some((l) => l.account_key === 'rewardsStoreExpense')).toBe(true);
  });

  it('validates Phase 6 loyalty settings and store item FMV', () => {
    const parsed = parseLoyaltySettings({
      soft_landing_mode: 'carryover_pct',
      carryover_pct: 25,
      anniversary_bonus: 500,
      points_inactivity_expiry_months: 12,
    });
    expect(parsed.error).toBeUndefined();
    expect(parsed.changes).toEqual({
      soft_landing_mode: 'carryover_pct',
      carryover_pct: 25,
      anniversary_bonus: 500,
      points_inactivity_expiry_months: 12,
    });

    const bad = parseLoyaltySettings({ carryover_pct: 75 });
    expect(bad.error).toBeTruthy();

    const item = parseStoreItem({ name: 'Seat Voucher', cost_points: 500, fair_market_value_usd: 100 });
    expect(item.value.fair_market_value_usd).toBe(100);
  });

  it('accepts rewards_memberships in scheduled reports config', () => {
    const norm = normalizeScheduledReports({ reports: ['daily_summary', 'rewards_memberships'], cadence: 'daily' });
    expect(norm.reports).toEqual(['daily_summary', 'rewards_memberships']);
  });

  it('builds bilingual EN/ES thermal reward vouchers and plain black-on-white lobby QR poster', () => {
    const en = buildBilingualRewardVoucherHtml({ venueName: 'Club', memberName: 'Alex', itemName: 'Free Hour', costPoints: 100 }, { lang: 'en' });
    const es = buildBilingualRewardVoucherHtml({ venueName: 'Club', memberName: 'Alex', itemName: 'Hora Gratis', costPoints: 100 }, { lang: 'es' });
    expect(en).toContain('REWARD PERK VOUCHER');
    expect(es).toContain('VALE DE RECOMPENSA');

    const poster = buildLobbyRewardsQrPosterHtml({
      venueName: 'Austin Poker Club',
      programName: 'House Loyalty',
      rewardsUrl: 'https://commander.smarter.poker/commander/rewards/42',
      tiers: [{ label: 'Gold', points: 100, perk: 'Free Coffee' }],
    });
    expect(poster).toContain('Austin Poker Club');
    expect(poster).toContain('House Loyalty');
    expect(poster).toContain('<svg');
  });
});
