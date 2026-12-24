/**
 * Route audit 2026-12-10 (CMD-B), POST /api/promotions (resource jackpot,
 * action payout_jackpot): the payout was whatever the request named, so a
 * 2,000 pool could be paid out as 200,000 (a 200,000 cage payout row and a
 * paid award), and two payouts sent together both paid. A jackpot now pays at
 * most what is in its pool, and only the pool that was read.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDB_PROMOS=<path to the origin/main copy>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

import { resetWithExtras } from './helpers/cmdbHarness';

const payouts = [];
vi.mock('../../src/lib/commander/cageTags', () => ({
  recordPromoPayout: vi.fn(async (_client, row) => { payouts.push(row); return { recorded: true }; }),
}));
vi.mock('../../src/lib/commander/promotionTotals', () => ({ recomputePromotionTotals: vi.fn(async () => null) }));

const { default: promotions } = await import(process.env.CMDB_PROMOS || '../../pages/api/promotions/index.js');

const MANAGER = staffRow('mgr-a', 12, 'manager');

beforeEach(() => {
  payouts.length = 0;
  resetWithExtras({
    commander_staff: [MANAGER],
    commander_venue_settings: [{ venue_id: 12, desk_customization: { dual_custody_promo_threshold: 0 } }],
    commander_progressive_jackpots: [{ id: 'jp-1', venue_id: 12, name: 'Bad Beat Jackpot', current_amount: 2000, seed_amount: 500, status: 'active' }],
    commander_promotions: [],
    commander_promotion_awards: [],
  });
});

const jackpot = () => harness.db.tables.commander_progressive_jackpots[0];
const payOut = async (body = {}) => call(promotions, {
  method: 'POST',
  headers: await staffHeader(MANAGER),
  body: { resource: 'jackpot', action: 'payout_jackpot', venue_id: 12, jackpot_id: 'jp-1', ...body },
});

describe('POST /api/promotions payout_jackpot', () => {
  it('restricted: a payout larger than the pool is refused and nothing is paid', async () => {
    const res = await payOut({ payout_amount: 200000 });
    expect(res.statusCode).toBe(400);
    expect(payouts).toHaveLength(0);
    expect(jackpot().current_amount).toBe(2000);
  });

  it('restricted: a second payout of the same pool is refused once the pool has been paid', async () => {
    const first = await payOut({ payout_amount: 2000 });
    expect(first.statusCode).toBe(200);
    const second = await payOut({ payout_amount: 2000 });
    expect(second.statusCode).toBe(400);
    // One payout: one cage row per recipient (loser, winner, table share), none more.
    expect(payouts.map((p) => p.sourceKey.split(':').pop())).toEqual(['loser', 'winner', 'table']);
  });

  it('restricted: a payout that raced another one (the pool moved after it was read) pays nothing', async () => {
    const realFrom = harness.db.client.from;
    let reads = 0;
    harness.db.client.from = (name) => {
      const b = realFrom(name);
      if (name === 'commander_progressive_jackpots') {
        const baseMaybe = b.maybeSingle;
        b.maybeSingle = async () => {
          const out = await baseMaybe.call(b);
          reads += 1;
          // After this request has read the pool, another payout resets it.
          if (reads === 1) jackpot().current_amount = 500;
          return out;
        };
      }
      return b;
    };
    const res = await payOut({ payout_amount: 2000 });
    expect(res.statusCode).toBe(409);
    expect(payouts).toHaveLength(0);
    expect(jackpot().current_amount).toBe(500);
  });

  it('allowed: the screen pays the whole pool and the jackpot resets to its seed', async () => {
    const res = await payOut({ payout_amount: 2000, loser_name: 'Pat Player', table_number: 4 });
    expect(res.statusCode).toBe(200);
    // One cage row per recipient, together the whole payout.
    expect(payouts.map((p) => p.sourceKey.split(':').pop())).toEqual(['loser', 'winner', 'table']);
    expect(payouts.reduce((t, p) => t + p.amount, 0)).toBe(2000);
    expect(payouts[0].playerName).toBe('Pat Player');
    expect(jackpot().current_amount).toBe(500);
  });

  it('allowed: a partial payout below the pool still works', async () => {
    const res = await payOut({ payout_amount: 1500, reset_amount: 500 });
    expect(res.statusCode).toBe(200);
    expect(payouts.reduce((t, p) => t + p.amount, 0)).toBe(1500);
  });
});
