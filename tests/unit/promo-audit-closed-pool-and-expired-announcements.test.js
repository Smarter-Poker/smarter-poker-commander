/**
 * Staff page audit 2026-12-11, the two route changes. Real handlers, real
 * auth.js, in-memory database.
 *  - POST /api/promotions (jackpot): a closed pool took drops and paid out
 *    from a tab opened before it was closed.
 *  - GET /api/announcements: expired rows were removed AFTER the newest 100
 *    rows were taken, so 100 expired flashes pushed a standing announcement
 *    off the TVs.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { resetCmdh } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const payouts = [];
vi.mock('../../src/lib/commander/cageTags', () => ({
  recordPromoPayout: vi.fn(async (_client, row) => { payouts.push(row); return { recorded: true }; }),
}));
vi.mock('../../src/lib/commander/promotionTotals', () => ({ recomputePromotionTotals: vi.fn(async () => null) }));

const { default: promotions } = await import('../../pages/api/promotions/index.js');
const { default: announcements } = await import('../../pages/api/announcements.js');

const MANAGER = staffRow('mgr-a', 12, 'manager');

describe('a closed jackpot pool', () => {
  beforeEach(() => {
    payouts.length = 0;
    resetWithExtras({
      commander_staff: [MANAGER],
      commander_progressive_jackpots: [
        { id: 'jp-closed', venue_id: 12, name: 'Old Pool', current_amount: 2000, seed_amount: 500, status: 'closed' },
        { id: 'jp-live', venue_id: 12, name: 'Bad Beat Jackpot', current_amount: 1000, seed_amount: 500, status: 'active' },
      ],
      commander_promotions: [],
      commander_promotion_awards: [],
    });
  });
  const pool = (id) => harness.db.tables.commander_progressive_jackpots.find((j) => j.id === id);
  const post = async (body) => call(promotions, {
    method: 'POST',
    headers: await staffHeader(MANAGER),
    body: { resource: 'jackpot', venue_id: 12, ...body },
  });

  it('restricted: takes no drop', async () => {
    const res = await post({ action: 'add_drop', jackpot_id: 'jp-closed', drop_amount: 100 });
    expect(res.statusCode).toBe(409);
    expect(pool('jp-closed').current_amount).toBe(2000);
  });

  it('restricted: pays nothing and writes no cage row', async () => {
    const res = await post({ action: 'payout_jackpot', jackpot_id: 'jp-closed', payout_amount: 2000 });
    expect(res.statusCode).toBe(409);
    expect(payouts).toHaveLength(0);
    expect(pool('jp-closed').current_amount).toBe(2000);
  });

  it('allowed: can still be reopened, and a live pool still takes a drop', async () => {
    const reopen = await post({ action: 'update_jackpot', jackpot_id: 'jp-closed', status: 'active' });
    expect(reopen.statusCode).toBe(200);
    const drop = await post({ action: 'add_drop', jackpot_id: 'jp-live', drop_amount: 100 });
    expect(drop.statusCode).toBe(200);
    expect(pool('jp-live').current_amount).toBe(1100);
  });
});

describe('GET /api/announcements with many expired rows', () => {
  const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * 60000).toISOString();

  beforeEach(() => {
    const expiredFlashes = Array.from({ length: 120 }, (_, i) => ({
      id: `flash-${i}`, venue_id: 12, message: `Splash Pot ${i}`, priority: 'urgent', expires_at: past, created_at: iso(i + 1),
    }));
    resetCmdh({
      commander_staff: [MANAGER],
      commander_club_announcements: [
        ...expiredFlashes,
        { id: 'standing', venue_id: 12, message: 'Kitchen Open Until Midnight', priority: 'normal', expires_at: null, created_at: iso(5000) },
        { id: 'timed', venue_id: 12, message: 'Tournament At Seven', priority: 'high', expires_at: future, created_at: iso(6000) },
      ],
    });
  });

  it('still returns the standing and unexpired announcements older than 100 expired ones', async () => {
    const res = await call(announcements, { method: 'GET', headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(200);
    const ids = res.body.data.map((a) => a.id).sort();
    expect(ids).toEqual(['standing', 'timed']);
  });

  it('include_expired=1 still lists expired rows', async () => {
    const res = await call(announcements, { method: 'GET', query: { include_expired: '1' }, headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.some((a) => String(a.id).startsWith('flash-'))).toBe(true);
  });
});
