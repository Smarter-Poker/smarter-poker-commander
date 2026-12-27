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

/** Where each route's tournament money is actually computed. */
function sharedSource(route) {
  if (route === 'reports/summary.js') return 'src/lib/commander/periodMetrics.js';
  if (route === 'close-day.js') return 'src/lib/commander/dayMoneySummary.js';
  return `pages/api/${route}`;
}

describe('tournament money law', () => {
  const tm = tournamentMoney(events, entries);

  it('preserves historical rebuys and add-ons at their original price', () => {
    // t1: 2 live entries x 35 = 70 (no fee on the 2 rebuys); pool 150 + (150 + 2x100 + 50) = 550
    expect(tm.perEvent.get('t1')).toMatchObject({ entries: 2, rebuys: 2, addons: 1, fees: 70, prize_pool: 550 });
    // t2: no rebuy price set, so the rebuy RPC charges nothing: 1 x 10 fee, 50 pool
    expect(tm.perEvent.get('t2')).toMatchObject({ entries: 1, rebuys: 1, fees: 10, prize_pool: 50 });
  });

  it('counts recorded rebuy fees separately from the pool and excludes cancelled fees', () => {
    const mixed = tournamentMoney(events, [entries[0], { ...entries[1], rebuy_fees: '35.00' }, { ...entries[2], rebuy_fees: 35 }]);
    expect(mixed).toMatchObject({ fees: 105, prize_pools: 550, rebuys: 2, addons: 1 });
  });

  it('agrees with the per-event reconciliation arithmetic', () => {
    const recon = fs.readFileSync('pages/api/tournaments/[id]/reconciliation.js', 'utf8');
    expect(recon).toMatch(/const expectedRebuys = money\(totalRebuys \* rebuyAmount \+ recordedRebuyFees\(live\)\);/);
    expect(recon).toMatch(/const rebuyAmount = Math\.max\(0, Number\(tournament\.rebuy_amount\) \|\| 0\);/);
  });

  it('cancelled events and cancelled entries carry no money', () => {
    expect(tm.perEvent.has('t3')).toBe(false);
    expect(tm.fees).toBe(80);
    expect(tm.prize_pools).toBe(600);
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
    // reports/summary.js computes through src/lib/commander/periodMetrics.js (shared with the weekly owner email)
    // close-day.js computes through src/lib/commander/dayMoneySummary.js (shared with the accounting journal post, 2026-12-11)
    const src = fs.readFileSync(sharedSource(route), 'utf8');
    if (route === 'reports/summary.js') expect(fs.readFileSync(`pages/api/${route}`, 'utf8')).toMatch(/computePeriodMetrics\(/);
    if (route === 'close-day.js') expect(fs.readFileSync(`pages/api/${route}`, 'utf8')).toMatch(/computeDayMoneySummary\(/);
    expect(src).toMatch(/tournamentMoney\(/);
    expect(src).not.toMatch(/current_entries\) \|\| 0\) \* \(Number\(t\.buyin_fee\)/);
  });

  it('every one of them picks the day by scheduled start', () => {
    for (const route of ['close-day.js', 'reports/summary.js', 'reports/daily.js', 'reports/revenue.js']) {
      const src = fs.readFileSync(sharedSource(route), 'utf8');
      expect(src).toMatch(/\.gte\('scheduled_start'/);
    }
    expect(fs.readFileSync('src/lib/commander/dayMoneySummary.js', 'utf8')).not.toMatch(/from\('commander_tournaments'\)\s*\.select\(TOURNAMENT_MONEY_COLUMNS\)\s*\.eq\('venue_id', venueId\)\s*\.gte\('created_at'/);
  });
});
