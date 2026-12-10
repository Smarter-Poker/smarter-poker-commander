/**
 * Route audit 2026-12-10 (CMD-J): the earlier lanes listed GET handlers with
 * no rate limit (the write methods of the same files were limited). Each now
 * applies LIMITS.read (120 a minute per caller and path) before its guard.
 * This runs the REAL limiter: the 121st read from one caller is refused. TV
 * screens that poll (announcements, displays, leaderboard entries) were left
 * as they are; see the changelog.
 * Pre-fix run: CMDJ_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness } from './helpers/w2cHarness';
import { mockRes } from './helpers/memoryDb';
import { resetCmdj, routePath } from './helpers/cmdjHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const ROUTES = [
  ['billing/index.js', '/api/billing', {}],
  ['clock-presets.js', '/api/clock-presets', {}],
  ['floor-calls.js', '/api/floor-calls', {}],
  ['game-types.js', '/api/game-types', {}],
  ['home-games/events/[id].js', '/api/home-games/events/g-1', { id: 'g-1' }],
  ['home-games/events/[id]/rsvp.js', '/api/home-games/events/g-1/rsvp', { id: 'g-1' }],
  ['home-games/events/index.js', '/api/home-games/events', {}],
  ['home-games/groups/[id]/announcements.js', '/api/home-games/groups/gr-1/announcements', { id: 'gr-1' }],
  ['incidents.js', '/api/incidents', {}],
  ['incidents/[id].js', '/api/incidents/i-1', { id: 'i-1' }],
  ['table-ratings.js', '/api/table-ratings', {}],
  ['venues/[id]/follow.js', '/api/venues/12/follow', { id: '12' }],
  ['dealers/fairness.js', '/api/dealers/fairness', {}],
  ['home-games/events/[id]/reviews.js', '/api/home-games/events/g-1/reviews', { id: 'g-1' }],
];

beforeEach(() => { resetCmdj({}); });

describe('GET reads are rate limited', () => {
  it.each(ROUTES.map((r, i) => [...r, i]))('restricted: %s refuses the 121st read from one caller', async (file, url, query, i) => {
    const { default: handler } = await import(routePath(`pages/api/${file}`));
    const ip = `198.51.100.${10 + i}`;
    let last = null;
    for (let n = 0; n < 121; n += 1) {
      last = mockRes();
      await handler({ method: 'GET', url, query, headers: { 'x-forwarded-for': ip }, socket: { remoteAddress: ip }, cookies: {} }, last);
    }
    expect(last.statusCode).toBe(429);
  });
});
