/**
 * Route audit 2026-12-10 (CMD-H): POST /api/venues/[id]/reviews (any signed-in
 * player) stored sub-ratings, title, content and the games list as sent; a
 * review moves the room's public trust score. GET had no rate limit and an
 * unbounded page size.
 * Pre-fix run: CMDH_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdh, routePath } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: reviews } = await import(routePath('pages/api/venues/[id]/reviews.js'));

beforeEach(() => {
  resetCmdh(
    {
      commander_venue_reviews: [],
      poker_venues: [{ id: 12, name: 'Room 12' }],
      commander_player_sessions: [{ id: 'sess-p1', venue_id: 12, player_id: 'player-1' }],
      profiles: [],
    },
    { 'tok-p': { id: 'player-1' } }
  );
});

const post = (body) => call(reviews, { method: 'POST', query: { id: '12' }, headers: { authorization: 'Bearer tok-p' }, body });

describe('POST /api/venues/[id]/reviews bounds a review', () => {
  it('restricted: a staff rating of 1e9 is refused', async () => {
    const res = await post({ overall_rating: 5, staff_rating: 1e9 });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_venue_reviews).toHaveLength(0);
  });
  it('restricted: a 100,000-character review is refused', async () => {
    const res = await post({ overall_rating: 4, content: 'r'.repeat(100000) });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_venue_reviews).toHaveLength(0);
  });
  it('restricted: a non-numeric overall rating is refused', async () => {
    const res = await post({ overall_rating: 'abc' });
    expect(res.statusCode).toBe(400);
  });
  it('allowed: an ordinary review is saved', async () => {
    const res = await post({ overall_rating: 4, staff_rating: 5, title: 'Good Room', content: 'Fast seats.' });
    expect(res.statusCode).toBe(201);
    expect(harness.db.tables.commander_venue_reviews).toHaveLength(1);
  });
});
