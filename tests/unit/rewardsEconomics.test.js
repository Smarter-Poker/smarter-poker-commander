import { describe, expect, it, vi } from 'vitest';
import {
  summarizeEconomics, seatDiscountCostByTier, compMultiplierCostByTier, monthlyLiabilityRows, liabilityCsv,
  detectRewardAnomalies, membershipDigestRows,
} from '../../src/lib/commander/rewardsEconomics';
import { buildWeeklyOwnerEmail } from '../../src/lib/commander/weeklyOwnerReport';

describe('rewards economics: totals', () => {
  it('sums plans and keeps venue-wide figures', () => {
    const s = summarizeEconomics({
      plans: [
        { active_members: 3, monthly_recurring: 106, grandfathered_members: 1, grandfathered_monthly_recurring: 30, grandfathered_monthly_gap: 10, sales: 1, renewals: 1, promo_discount: 4, upgrade_credit: 0, new_sales: 0 },
        { active_members: 1, monthly_recurring: 23.01, sales: 2, new_sales: 2, upgrades: 1, upgrade_credit: 20.005 },
      ],
      lapses: 2, comp_balance_outstanding: 19.75,
    });
    expect(s).toMatchObject({ active_members: 4, monthly_recurring: 129.01, grandfathered_members: 1, sales: 3, renewals: 1, new_sales: 2, upgrades: 1, promo_discount: 4, upgrade_credit: 20.01, lapses: 2, comp_balance_outstanding: 19.75 });
  });

  it('an empty or failed economics result is zeros, not a crash', () => {
    expect(summarizeEconomics(null).active_members).toBe(0);
  });
});

describe('rewards economics: perk costs', () => {
  const plans = [
    { tier: 'monthly', seat_fee_discount_pct: 20, comp_multiplier: 2 },
    { tier: 'yearly', seat_fee_discount_pct: 100, comp_multiplier: 1 },
  ];
  it('seat-fee discount given = charge x pct / (100 - pct), free sessions counted apart', () => {
    const rows = seatDiscountCostByTier([
      { membership_tier: 'monthly', total_charge: 40 },
      { membership_tier: 'Monthly', total_charge: 8 },
      { membership_tier: 'yearly', total_charge: 0 },
      { membership_tier: 'daily', total_charge: 50 },
    ], plans);
    expect(rows.find((r) => r.tier === 'monthly')).toMatchObject({ sessions: 2, charged: 48, estimated_discount: 12 });
    expect(rows.find((r) => r.tier === 'yearly')).toMatchObject({ sessions: 1, free_sessions: 1, estimated_discount: 0 });
    expect(rows.find((r) => r.tier === 'daily')).toBeUndefined();
  });
  it('comp multiplier extra = amount x (m - 1) / m for awards only', () => {
    const members = new Map([['a', { membership_tier: 'monthly' }], ['b', { membership_tier: 'daily' }]]);
    const rows = compMultiplierCostByTier([
      { member_id: 'a', type: 'award', amount: 10 },
      { member_id: 'a', type: 'auto_hourly', amount: 6 },
      { member_id: 'a', type: 'redeem', amount: -50 },
      { member_id: 'b', type: 'award', amount: 10 },
    ], members, plans);
    expect(rows).toEqual([{ tier: 'monthly', comp_multiplier: 2, awards: 2, awarded: 16, estimated_extra: 8 }]);
  });
});

describe('rewards economics: monthly liability CSV', () => {
  const rows = monthlyLiabilityRows({
    timeZone: 'America/Chicago',
    adjustments: [
      { source: 'manager_bonus', points_delta: 500, created_at: '2026-11-15T18:00:00Z' },
      { source: 'auto:session:x', points_delta: 20, created_at: '2026-11-15T18:00:00Z' },
      { source: 'correction', points_delta: -30, created_at: '2026-12-01T07:30:00Z' },
      // 2026-12-01 03:00 UTC is still November in Chicago.
      { source: 'status_match', points_delta: 0, floor_tier: 'Gold', created_at: '2026-12-01T03:00:00Z' },
    ],
    redemptions: [
      { cost_points: 100, created_at: '2026-12-02T18:00:00Z' },
      { cost_points: 999, created_at: '2026-12-02T18:00:00Z', voided_at: '2026-12-02T19:00:00Z' },
    ],
    comps: [
      { type: 'award', amount: 25, created_at: '2026-12-03T18:00:00Z' },
      { type: 'void', amount: -5, created_at: '2026-12-03T19:00:00Z' },
      { type: 'void', amount: 4, created_at: '2026-12-03T19:00:00Z' },
      { type: 'redeem', amount: -10, created_at: '2026-12-04T18:00:00Z' },
      { type: 'expired', amount: -2.5, created_at: '2026-12-05T18:00:00Z' },
    ],
  });
  it('splits flows by the venue month', () => {
    expect(rows.map((r) => r.month)).toEqual(['2026-11', '2026-12']);
    expect(rows[0]).toMatchObject({ manual_points: 500, auto_points: 20, points_removed: 0 });
    expect(rows[1]).toMatchObject({ points_removed: 30, points_redeemed: 100, comps_issued: 25, comps_reversed: 5, comps_redeemed: 10, comps_expired: 2.5, comp_net_change: 7.5 });
  });
  it('exports a CSV with the outstanding figures and a formula guard', () => {
    const csv = liabilityCsv(rows, { pointsOutstanding: 260, compOutstanding: 19.75, period: { start_key: '2026-11-01', end_key: '2026-12-13' }, asOf: '2026-12-14T00:00:00Z' });
    expect(csv).toContain('Month,Manual Points Granted');
    expect(csv).toContain('2026-12,0,0,30,100,25.00,5.00,10.00,2.50,7.50');
    expect(csv).toContain('Points Outstanding (Spendable Now),260');
    expect(csv).toContain('Comp Balance Outstanding Now,19.75');
    const unavailable = liabilityCsv([], { pointsOutstanding: null, compOutstanding: null });
    expect(unavailable).toContain('Points Outstanding (Spendable Now),Unavailable');
  });
});

describe('rewards economics: anti-abuse anomalies', () => {
  const t = (d) => `2026-12-${String(d).padStart(2, '0')}T18:00:00Z`;
  const periodStartMs = Date.parse('2026-12-01T00:00:00Z');
  const grants = [100, 120, 80, 100, 110].map((p, i) => ({ id: `g${i}`, source: 'manager_bonus', points_delta: p, member_id: `m${i}`, created_at: t(2 + i) }));

  it('flags a grant above the fixed threshold or above N x the venue median', () => {
    const out = detectRewardAnomalies({
      periodStartMs,
      adjustments: [...grants,
        { id: 'big', source: 'manager_bonus', points_delta: 600, member_id: 'x', created_at: t(10), created_by_name: 'Sam' },
        { id: 'huge', source: 'manager_bonus', points_delta: 5000, member_id: 'y', created_at: t(11) },
        { id: 'old', source: 'manager_bonus', points_delta: 9000, member_id: 'z', created_at: '2026-10-01T00:00:00Z' },
        { id: 'auto', source: 'auto:session:1', points_delta: 9000, member_id: 'z', created_at: t(12) }],
    });
    const grantsFlagged = out.filter((a) => a.kind === 'large_manual_grant');
    expect(grantsFlagged.map((a) => a.adjustment_id).sort()).toEqual(['big', 'huge']);
    expect(grantsFlagged.find((a) => a.adjustment_id === 'huge').severity).toBe('high');
    expect(grantsFlagged.find((a) => a.adjustment_id === 'big')).toMatchObject({ median: 115, by: 'Sam', severity: 'medium' });
  });

  it('does not use a median with too few grants to judge by', () => {
    const out = detectRewardAnomalies({ periodStartMs, adjustments: [grants[0], { id: 'b', source: 'manager_bonus', points_delta: 900, member_id: 'q', created_at: t(9) }] });
    expect(out).toEqual([]);
  });

  it('flags repeated status-match floors for one player', () => {
    const out = detectRewardAnomalies({
      periodStartMs,
      adjustments: [
        { source: 'status_match', floor_tier: 'Gold', points_delta: 0, member_id: 'p', created_at: '2026-11-10T00:00:00Z', created_by_name: 'A' },
        { source: 'status_match', floor_tier: 'VIP', points_delta: 0, member_id: 'p', created_at: t(5), created_by_name: 'B' },
        { source: 'status_match', floor_tier: 'Gold', points_delta: 0, member_id: 'once', created_at: t(5) },
      ],
    });
    expect(out).toEqual([expect.objectContaining({ kind: 'repeated_status_match', member_id: 'p', count: 2, tiers: ['Gold', 'VIP'], by: ['A', 'B'] })]);
  });

  it('flags overlapping sessions for one member but not a table move', () => {
    const out = detectRewardAnomalies({
      periodStartMs,
      nowMs: Date.parse('2026-12-05T23:00:00Z'),
      sessions: [
        { id: 's1', member_id: 'm', table_number: 1, started_at: '2026-12-05T18:00:00Z', ended_at: '2026-12-05T20:00:00Z' },
        { id: 's2', member_id: 'm', table_number: 2, started_at: '2026-12-05T19:00:00Z', ended_at: '2026-12-05T21:00:00Z' },
        { id: 's3', member_id: 'n', table_number: 1, started_at: '2026-12-05T18:00:00Z', ended_at: '2026-12-05T20:00:30Z' },
        { id: 's4', member_id: 'n', table_number: 3, started_at: '2026-12-05T20:00:00Z', status: 'active' },
      ],
    });
    expect(out).toEqual([expect.objectContaining({ kind: 'overlapping_sessions', member_id: 'm', session_ids: ['s1', 's2'], overlap_minutes: 60, severity: 'high' })]);
  });
});

describe('owner digest: Memberships & Rewards block', () => {
  const base = {
    venueName: 'Test Room', week: { start: '2026-12-07', end: '2026-12-13' },
    current: { revenue: 100, total_players: 4, table_hours: 3, tournaments_run: 0, revenue_breakdown: {} },
    prev: { revenue: 50, total_players: 2, table_hours: 1, tournaments_run: 0, revenue_breakdown: {} },
  };
  it('adds the section with every figure', () => {
    const email = buildWeeklyOwnerEmail({ ...base, memberships: { new_signups: 3, renewals: 2, lapses: 1, expiring_this_week: 4, tier_ups: 5, promo_discount: 12.5, upgrade_credit: 7, anomalies: 2 } });
    expect(email.html).toContain('MEMBERSHIPS &amp; REWARDS');
    expect(email.text).toContain('Memberships & Rewards');
    for (const line of ['New Signups: 3', 'Renewals: 2', 'Lapsed: 1', 'Expiring In The Next 7 Days: 4', 'Tier-Ups: 5', 'Promo Code Discounts: $12.50', 'Upgrade Credits: $7.00', 'Rewards Anomalies: 2']) {
      expect(email.text).toContain(line);
    }
  });
  it('a failed read says Unavailable, never zero, and an older caller gets no section', () => {
    expect(buildWeeklyOwnerEmail({ ...base, memberships: null }).text).toContain('Memberships And Rewards: Unavailable This Week');
    expect(buildWeeklyOwnerEmail(base).text).not.toContain('Memberships & Rewards');
    expect(membershipDigestRows(null)).toHaveLength(1);
  });
});

describe('weekly run wiring', () => {
  it('the weekly route gathers the digest without touching the schedule', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('pages/api/internal/weekly-owner-report.js', 'utf8');
    expect(src).toMatch(/gatherMembershipDigest\(sb, venue\.id/);
    expect(src).toMatch(/buildWeeklyOwnerEmail\(\{[^}]*memberships \}\)/);
    vi.restoreAllMocks();
  });
});
