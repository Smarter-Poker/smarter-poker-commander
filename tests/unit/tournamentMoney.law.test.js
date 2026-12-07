/**
 * LAW: one rule for tournament money, used by Close Day and every report.
 * They each had their own arithmetic and disagreed for the same day.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { tournamentMoney } from '../../src/lib/commander/tournamentMoney';

const events = [
  { id: 't1', status: 'completed', buyin_amount: 150, buyin_fee: 35, rebuy_amount: 100, addon_amount: 50 },
  { id: 't2', status: 'running', buyin_amount: 50, buyin_fee: 10 },
  { id: 't3', status: 'cancelled', buyin_amount: 500, buyin_fee: 100 },
  { id: 't4', status: 'registration', buyin_amount: 20, buyin_fee: 5 },
];
const entries = [
  { tournament_id: 't1', status: 'eliminated', rebuy_count: 0, addon_taken: false },
  { tournament_id: 't1', status: 'active', rebuy_count: 2, addon_taken: true },
  { tournament_id: 't1', status: 'cancelled', rebuy_count: 1, addon_taken: true },
  { tournament_id: 't2', status: 'registered', rebuy_count: 1 },
  { tournament_id: 't3', status: 'registered', rebuy_count: 0 },
  { tournament_id: 'unknown', status: 'registered' },
];

describe('tournament money law', () => {
  const tm = tournamentMoney(events, entries);

  it('charges the fee per bullet and prices rebuys and add-ons properly', () => {
    // t1: 2 live entries + 2 rebuys = 4 bullets x 35 = 140; pool 150 + (150 + 2x100 + 50) = 550
    expect(tm.perEvent.get('t1')).toMatchObject({ entries: 2, rebuys: 2, addons: 1, fees: 140, prize_pool: 550 });
    // t2: rebuy priced at the buy-in when no rebuy price is set: 2 x 10 fees, 50 + 50 pool
    expect(tm.perEvent.get('t2')).toMatchObject({ entries: 1, rebuys: 1, fees: 20, prize_pool: 100 });
  });

  it('cancelled events and cancelled entries carry no money', () => {
    expect(tm.perEvent.has('t3')).toBe(false);
    expect(tm.fees).toBe(160);
    expect(tm.prize_pools).toBe(650);
    expect(tm.entries).toBe(3);
  });

  it('an event counts as run only once it has started', () => {
    expect(tm.events).toBe(3);
    expect(tm.events_run).toBe(2);
  });

  it('survives junk', () => {
    expect(tournamentMoney(null, null).fees).toBe(0);
  });

  it.each(['close-day.js', 'reports/summary.js', 'reports/daily.js', 'reports/revenue.js'])('%s uses the shared rule', (route) => {
    const src = fs.readFileSync(`pages/api/${route}`, 'utf8');
    expect(src).toMatch(/tournamentMoney\(/);
    expect(src).not.toMatch(/current_entries\) \|\| 0\) \* \(Number\(t\.buyin_fee\)/);
  });

  it('every one of them picks the day by scheduled start', () => {
    for (const route of ['close-day.js', 'reports/summary.js', 'reports/daily.js', 'reports/revenue.js']) {
      const src = fs.readFileSync(`pages/api/${route}`, 'utf8');
      expect(src).toMatch(/\.gte\('scheduled_start'/);
    }
    expect(fs.readFileSync('pages/api/close-day.js', 'utf8')).not.toMatch(/from\('commander_tournaments'\)\s*\.select\(TOURNAMENT_MONEY_COLUMNS\)\s*\.eq\('venue_id', venueId\)\s*\.gte\('created_at'/);
  });
});
