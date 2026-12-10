/**
 * Route audit 2026-12-10 (CMD-I):
 *  - POST /api/sync-tournament-to-club publishes a public, approved post on
 *    the room's Club Page. It answered any staff session and printed the
 *    body's `tournament` object (name, guarantee, prize pool) with no check
 *    that the event exists or belongs to the room. It now needs a
 *    supervisor and describes the tournament as the database holds it.
 *  - POST /api/broadcasts/weekly-recap took any text as week_key, which keys
 *    the recap's once-a-week guard, so each new string posted it again.
 * Pre-fix run: CMDI_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdi, routePath } from './helpers/cmdiHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));
const published = [];
vi.mock(process.env.CMDI_PRE ? `${process.env.CMDI_PRE}/src/lib/commander/socialAutoPost` : '../../src/lib/commander/socialAutoPost', () => ({
  publishVenueSocialEvent: vi.fn(async (_sb, args) => { published.push(args); return { published: true }; }),
  formatSocialEventPost: () => ({ content: 'recap', metadata: { commander_event_key: 'k' } }),
}));

const { default: sync } = await import(routePath('pages/api/sync-tournament-to-club.js'));
const { default: recap } = await import(routePath('pages/api/broadcasts/weekly-recap.js'));
const DEALER = staffRow('dealer-a', 12, 'dealer');
const FLOOR = staffRow('floor-a', 12, 'floor');
const MANAGER = staffRow('mgr-a', 12, 'manager');
const OURS = '66666666-6666-4666-8666-666666666666';
const THEIRS = '77777777-7777-4777-8777-777777777777';

beforeEach(() => {
  published.length = 0;
  resetCmdi({
    commander_staff: [DEALER, FLOOR, MANAGER],
    social_pages: [{ id: 'page-12', owner_id: 'owner-12', linked_venue_id: '12' }],
    social_page_posts: [],
    commander_tournaments: [
      { id: OURS, venue_id: 12, name: 'Friday Deepstack', tournament_type: 'freezeout', buyin_amount: 100, buyin_fee: 20, starting_chips: 20000, scheduled_start: '2026-12-11T01:00:00Z', guaranteed_pool: 5000, status: 'scheduled' },
      { id: THEIRS, venue_id: 99, name: 'Other Room Event', tournament_type: 'freezeout', buyin_amount: 50, status: 'scheduled' },
    ],
    commander_games: [], commander_high_hands: [], commander_waitlist: [],
    poker_venues: [{ id: 12, name: 'Room Twelve', slug: 'room-twelve' }],
  });
});

const syncAs = async (row, tournament) => call(sync, { method: 'POST', headers: await staffHeader(row), body: { venue_id: 12, tournament } });
const posts = () => harness.db.tables.social_page_posts;

describe('POST /api/sync-tournament-to-club', () => {
  it("restricted: a dealer session cannot post on the room's Club Page", async () => {
    const res = await syncAs(DEALER, { id: OURS });
    expect(res.statusCode).toBe(403);
    expect(posts()).toHaveLength(0);
  });

  it('restricted: a body tournament with no saved event behind it is not published', async () => {
    const res = await syncAs(FLOOR, { name: 'Free 1,000,000 Guarantee', guaranteed_pool: 1000000 });
    expect(res.statusCode).toBe(400);
    expect(posts()).toHaveLength(0);
  });

  it("restricted: another room's tournament id is not published here", async () => {
    const res = await syncAs(FLOOR, { id: THEIRS, venue_id: 12 });
    expect(res.statusCode).toBe(404);
    expect(posts()).toHaveLength(0);
  });

  it('allowed: a floor supervisor publishes the event as the database holds it', async () => {
    const res = await syncAs(FLOOR, { id: OURS, name: 'Free 1,000,000 Guarantee', guaranteed_pool: 1000000 });
    expect(res.statusCode).toBe(201);
    expect(posts()).toHaveLength(1);
    expect(posts()[0].content).toContain('Friday Deepstack');
    expect(posts()[0].content).not.toContain('1,000,000');
  });
});

describe('POST /api/broadcasts/weekly-recap week_key', () => {
  const post = async (week_key) => call(recap, { method: 'POST', headers: await staffHeader(MANAGER), body: { venue_id: 12, week_key } });

  it('restricted: an invented week key cannot republish the recap', async () => {
    const res = await post('spam-1');
    expect(res.statusCode).toBe(400);
    expect(published).toHaveLength(0);
  });

  it('allowed: no key files the current week', async () => {
    const res = await post(undefined);
    expect(res.statusCode).toBe(200);
    expect(published).toHaveLength(1);
  });
});
