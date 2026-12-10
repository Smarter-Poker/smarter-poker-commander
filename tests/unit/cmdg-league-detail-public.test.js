/**
 * Route audit 2026-12-10 (CMD-G), GET /api/leagues/[id]: the read needs no
 * sign-in and selected every column of the league (the organizer's account
 * id, internal settings), and answered for draft and cancelled leagues the
 * public list hides. It now sends the public list's columns and statuses.
 * Real handler, in-memory database that returns only the selected columns.
 * Pre-fix run: CMDG_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdg, routePath } from './helpers/cmdgHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: league } = await import(routePath('pages/api/leagues/[id]/index.js'));

const LEAGUE = { id: 'lg-1', venue_id: 12, name: 'Winter Points', status: 'active', prize_pool: 5000, created_by: 'owner-account-7', settings: { payout_secret: 'x' }, created_at: '2026-12-01T00:00:00Z' };

beforeEach(() => {
  resetCmdg({ commander_leagues: [{ ...LEAGUE }, { ...LEAGUE, id: 'lg-2', status: 'draft', name: 'Unannounced' }], commander_league_standings: [] });
});

const get = (id) => call(league, { method: 'GET', query: { id } });

describe('GET /api/leagues/[id] without a sign-in', () => {
  it('restricted: the organizer account and internal settings are not sent', async () => {
    const res = await get('lg-1');
    expect(res.statusCode).toBe(200);
    expect(res.body.data.league).toMatchObject({ id: 'lg-1', name: 'Winter Points', prize_pool: 5000 });
    expect(res.body.data.league).not.toHaveProperty('created_by');
    expect(res.body.data.league).not.toHaveProperty('settings');
  });

  it('restricted: a draft league is not shown', async () => {
    const res = await get('lg-2');
    expect(res.statusCode).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('Unannounced');
  });
});
