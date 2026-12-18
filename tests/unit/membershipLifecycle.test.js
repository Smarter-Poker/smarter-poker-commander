import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  readGraceHours, normalizePromoCode, membershipState, openHold, heldDaysThisYear, monthKeyIn, bucketExpiring,
} from '../../src/lib/commander/membershipLifecycle';
import { isInVenueGrace, __resetGraceCache, resolveEffectiveMemberPerks } from '../../src/lib/commander/rewardTierEvents';
import { buildPromoRow } from '../../pages/api/memberships/promo-codes';

const root = path.resolve(__dirname, '../..');
const NOW = Date.parse('2026-12-14T03:00:00Z');
const H = 3600 * 1000;

describe('membership lifecycle helpers', () => {
  it('grace hours are only 0, 24, 48 or 72', () => {
    expect(readGraceHours({ tc_config: { membership_grace_hours: 48 } })).toBe(48);
    expect(readGraceHours({ tc_config: { membership_grace_hours: 500 } })).toBe(0);
    expect(readGraceHours(null)).toBe(0);
  });

  it('promo codes normalize and reject junk', () => {
    expect(normalizePromoCode(' save10 ')).toBe('SAVE10');
    expect(normalizePromoCode('')).toBe('');
    expect(normalizePromoCode('a;drop')).toBeNull();
  });

  it('states: active, grace, expired', () => {
    const m = { membership_tier: 'monthly', membership_status: 'active' };
    expect(membershipState({ ...m, membership_expires: new Date(NOW + H).toISOString() }, { nowMs: NOW }).state).toBe('active');
    expect(membershipState({ ...m, membership_expires: new Date(NOW - H).toISOString() }, { graceHours: 24, nowMs: NOW }).state).toBe('grace');
    expect(membershipState({ ...m, membership_expires: new Date(NOW - 30 * H).toISOString() }, { graceHours: 24, nowMs: NOW }).state).toBe('expired');
    expect(membershipState({ ...m, membership_status: 'suspended', membership_expires: new Date(NOW - H).toISOString() }, { graceHours: 72, nowMs: NOW }).state).toBe('expired');
  });

  it('holds: open hold and net days this year', () => {
    const holds = [
      { ends_at: new Date(NOW + 5 * 24 * H).toISOString(), days: 10, created_at: new Date(NOW - 5 * 24 * H).toISOString() },
      { ends_at: new Date(NOW - 50 * 24 * H).toISOString(), days: 20, days_returned: 5, ended_early_at: 'x', created_at: new Date(NOW - 80 * 24 * H).toISOString() },
      { ends_at: new Date(NOW - 400 * 24 * H).toISOString(), days: 30, created_at: new Date(NOW - 420 * 24 * H).toISOString() },
    ];
    expect(openHold(holds, NOW)).toBe(holds[0]);
    expect(heldDaysThisYear(holds, NOW)).toBe(25);
  });

  it('month key follows the club time zone', () => {
    expect(monthKeyIn('America/Chicago', Date.parse('2026-12-01T03:00:00Z'))).toBe('2026-11');
    expect(monthKeyIn('UTC', Date.parse('2026-12-01T03:00:00Z'))).toBe('2026-12');
  });

  it('expiring list splits soon and grace', () => {
    const base = { membership_tier: 'weekly', membership_status: 'active' };
    const out = bucketExpiring([
      { ...base, id: 'a', membership_expires: new Date(NOW + 2 * 24 * H).toISOString() },
      { ...base, id: 'b', membership_expires: new Date(NOW - 2 * H).toISOString() },
      { ...base, id: 'c', membership_expires: new Date(NOW + 20 * 24 * H).toISOString() },
    ], { graceHours: 24, nowMs: NOW });
    expect(out.soon.map((m) => m.id)).toEqual(['a']);
    expect(out.soon[0].days_left).toBe(2);
    expect(out.grace.map((m) => m.id)).toEqual(['b']);
  });
});

describe('grace keeps plan perks', () => {
  const settingsDb = (hours) => ({
    from: (table) => {
      const q = {
        select: () => q, eq: () => q, ilike: () => q,
        maybeSingle: async () => table === 'commander_venue_settings'
          ? { data: { desk_customization: { tc_config: { membership_grace_hours: hours } } }, error: null }
          : { data: { id: 'p', tier: 'monthly', name: 'Monthly', comp_multiplier: 1.5, seat_fee_discount_pct: 10, priority_waitlist: true, is_active: true }, error: null },
      };
      return q;
    },
  });
  const lapsed = { membership_tier: 'monthly', membership_status: 'active', membership_expires: new Date(NOW - 5 * H).toISOString() };

  it('inside the window the paid plan still applies', async () => {
    __resetGraceCache();
    expect(await isInVenueGrace(settingsDb(24), 1, lapsed, NOW)).toBe(true);
    __resetGraceCache();
    const perks = await resolveEffectiveMemberPerks(settingsDb(24), { venueId: 1, memberId: 'm', member: lapsed, nowMs: NOW });
    expect(perks.seat_fee_discount_pct).toBe(10);
    expect(perks.in_grace_period).toBe(true);
  });

  it('no window, or a pending payment, gets nothing', async () => {
    __resetGraceCache();
    expect(await isInVenueGrace(settingsDb(0), 1, lapsed, NOW)).toBe(false);
    __resetGraceCache();
    expect(await isInVenueGrace(settingsDb(72), 1, { ...lapsed, membership_active: false }, NOW)).toBe(false);
    __resetGraceCache();
    expect(await isInVenueGrace(settingsDb(72), 1, { ...lapsed, membership_expires: new Date(NOW - 80 * H).toISOString() }, NOW)).toBe(false);
  });
});

describe('promo code validation', () => {
  it('builds a clean row', () => {
    const { row } = buildPromoRow({ code: 'grand-open', kind: 'percent', value: '50', max_redemptions: '20' }, 7);
    expect(row).toMatchObject({ venue_id: 7, code: 'GRAND-OPEN', kind: 'percent', value: 50, max_redemptions: 20, per_member_limit: 1 });
  });
  it('rejects bad input', () => {
    expect(buildPromoRow({ code: 'x', kind: 'percent', value: 10 }, 1).error).toMatch(/Promo Codes/);
    expect(buildPromoRow({ code: 'ABC', kind: 'percent', value: 150 }, 1).error).toMatch(/1 To 100/);
    expect(buildPromoRow({ code: 'ABC', kind: 'free', value: 1 }, 1).error).toMatch(/Choose/);
    expect(buildPromoRow({ code: 'ABC', kind: 'amount', value: 5, starts_at: '2026-12-20', ends_at: '2026-12-10' }, 1).error).toMatch(/After/);
  });
});

describe('wiring', () => {
  it('cashier sends promo and credit only from a quote, and the API forwards them only when present', () => {
    const page = fs.readFileSync(path.join(root, 'src/components/commander/cashier/cashierMemberSales.js'), 'utf8');
    expect(page).toMatch(/quoteUsable \? \{ apply_credit: true/);
    const api = fs.readFileSync(path.join(root, 'pages/api/cashier.js'), 'utf8');
    expect(api).toMatch(/\.\.\.\(promoCode \? \{ p_promo_code: promoCode \} : \{\}\)/);
    expect(api).toMatch(/\.\.\.\(apply_credit === true \? \{ p_apply_credit: true \} : \{\}\)/);
  });
  it('member profile and membership plans render the lifecycle tools', () => {
    expect(fs.readFileSync(path.join(root, 'pages/commander/members/[id].js'), 'utf8')).toMatch(/<MembershipLifecyclePanel/);
    expect(fs.readFileSync(path.join(root, 'pages/commander/membership-plans.js'), 'utf8')).toMatch(/<MembershipLifecycleAdmin/);
  });
  it('the database proof runs in CI', () => {
    expect(fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')).toMatch(/test-membership-lifecycle\.sh/);
  });
});
