import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { parsePromoSchedule, parseGameMultipliers, parseLoyaltySettings, parseStoreItem, describeWindow } from '../../src/lib/commander/loyaltyRules';
import { nextSeasonReset } from '../../src/lib/commander/loyaltyAwards';

const root = path.resolve(__dirname, '../..');

describe('loyalty settings validation', () => {
  it('accepts clean windows and rejects overlaps, including past midnight', () => {
    expect(parsePromoSchedule([{ days: [1, 2], start: '10:00', end: '14:00', multiplier: 2 }]).value[0].multiplier).toBe(2);
    expect(parsePromoSchedule([
      { days: [1], start: '10:00', end: '14:00', multiplier: 2 },
      { days: [1], start: '13:00', end: '15:00', multiplier: 1.5 },
    ]).error).toMatch(/Overlap/);
    expect(parsePromoSchedule([
      { days: [5], start: '22:00', end: '02:00', multiplier: 2 },
      { days: [6], start: '01:00', end: '03:00', multiplier: 2 },
    ]).error).toMatch(/Overlap/);
    expect(parsePromoSchedule([{ days: [8], start: '10:00', end: '11:00', multiplier: 2 }]).error).toMatch(/Day/);
    expect(parsePromoSchedule([{ days: [1], start: '10:00', end: '11:00', multiplier: 9 }]).error).toMatch(/5x/);
  });
  it('game multipliers need a game or stakes', () => {
    expect(parseGameMultipliers([{ stakes: '5 / 10', multiplier: 1.5 }]).value[0]).toEqual({ stakes: '5/10', multiplier: 1.5 });
    expect(parseGameMultipliers([{ multiplier: 1.5 }]).error).toMatch(/Game Or Stakes/);
  });
  it('settings and store items', () => {
    expect(parseLoyaltySettings({ streak_days: 3, streak_bonus: 50 }).changes).toEqual({ streak_days: 3, streak_bonus: 50 });
    expect(parseLoyaltySettings({ streak_days: 9 }).error).toBeTruthy();
    expect(parseLoyaltySettings({}).error).toMatch(/Nothing/);
    expect(parseStoreItem({ name: 'Free Hour', cost_points: 200 }).value).toMatchObject({ cost_points: 200, stock: null });
    expect(parseStoreItem({ name: 'X', cost_points: 0 }).error).toBeTruthy();
    expect(describeWindow({ days: [1, 2], start: '10:00', end: '14:00', multiplier: 2, label: 'Morning' })).toBe('Morning: Mon, Tue 10:00-14:00 2x');
  });
});

describe('season countdown', () => {
  it('monthly, quarterly and annual resets fall on local midnight', () => {
    const now = Date.parse('2026-12-14T18:00:00Z');
    expect(nextSeasonReset('monthly', 'America/Chicago', now).at).toBe('2027-01-01T06:00:00.000Z');
    expect(nextSeasonReset('quarterly', 'America/Chicago', Date.parse('2026-05-10T12:00:00Z')).at).toBe('2026-07-01T05:00:00.000Z');
    expect(nextSeasonReset('annual', 'America/Chicago', now).days_left).toBe(18);
    expect(nextSeasonReset('lifetime', 'America/Chicago', now)).toBeNull();
  });
});

describe('wiring', () => {
  it('session stop, close day, check-in and membership sales trigger the awards', () => {
    expect(fs.readFileSync(path.join(root, 'pages/api/time-billing/sessions/[id]/stop.js'), 'utf8')).toMatch(/awardSessionBonus\(/);
    expect(fs.readFileSync(path.join(root, 'pages/api/close-day.js'), 'utf8')).toMatch(/sweepSessionBonuses\(/);
    expect(fs.readFileSync(path.join(root, 'pages/api/members/checkin.js'), 'utf8')).toMatch(/checkBirthday\(/);
    // The Cashier and Quick Renew share what follows a sale.
    expect(fs.readFileSync(path.join(root, 'src/lib/commander/membershipSale.js'), 'utf8')).toMatch(/awardReferral\(/);
    for (const route of ['pages/api/cashier.js', 'pages/api/members/quick-renew.js']) {
      expect(fs.readFileSync(path.join(root, route), 'utf8')).toMatch(/await afterMembershipSale\(/);
    }
  });
  it('the database proof runs in CI', () => {
    expect(fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')).toMatch(/test-reward-loyalty\.sh/);
  });
});
