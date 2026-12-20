/**
 * Security leftovers lane (2026-12-10): the open "Left" items of the
 * 2026-12-08 review and route audits CMD-A..CMD-J that had a clear fix.
 * Each handler test runs the real route over the in-memory database with the
 * real auth.js. Pre-fix run: CMDJ_PRE=<git archive of origin/main before this
 * lane> makes routePath load the old routes; every "restricted" case failed
 * there.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { resetCmdj, routePath } from './helpers/cmdjHarness';

process.env.STRIPE_SECRET_KEY = 'sk_test_leftovers';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
// 2026-12-20: src/lib/commander/rateLimit.js counts on this limiter now (it ran the
// vendored one through a re-export shim), so the mock keeps the real counter.
vi.mock('../../src/lib/apiRateLimit', async (orig) => ({ rateLimit: (await orig()).rateLimit, applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('stripe', () => ({
  default: class FakeStripe {
    constructor() {
      this.billingPortal = { sessions: { create: async () => ({ url: 'https://billing.example.invalid/session' }) } };
      this.customers = { create: async () => ({ id: 'cus_x' }) };
      this.checkout = { sessions: { create: async () => ({ url: 'https://checkout.example.invalid/' }) } };
    }
  },
}));

const { default: activity } = await import(routePath('pages/api/activity.js'));
const { default: clockPresets } = await import(routePath('pages/api/clock-presets.js'));
const { default: gameTypes } = await import(routePath('pages/api/game-types.js'));
const { default: plans } = await import(routePath('pages/api/membership-plans.js'));
const { default: venuePosts } = await import(routePath('pages/api/venues/[id]/posts.js'));
const { default: venuePost } = await import(routePath('pages/api/venues/[id]/posts/[postId].js'));
const { default: venuePhotos } = await import(routePath('pages/api/venues/[id]/photos.js'));
const { default: leads } = await import(routePath('pages/api/leads.js'));
const { default: manageSubscription } = await import(routePath('pages/api/manage-subscription.js'));
const { default: tableRatings } = await import(routePath('pages/api/table-ratings.js'));
const { default: reputation } = await import(routePath('pages/api/reputation.js'));
const { default: members } = await import(routePath('pages/api/members/index.js'));
const { default: timeClock } = await import(routePath('pages/api/time-clock.js'));
const { default: playerSession } = await import(routePath('pages/api/sessions/[id].js'));

const OWNER = staffRow('own-l', 12, 'owner', { user_id: 'owner-user' });
const MANAGER = staffRow('mgr-l', 12, 'manager', { user_id: 'mgr-user' });
const MANAGER_2 = staffRow('mgr-l2', 12, 'manager', { user_id: 'mgr2-user' });
const ADMIN = staffRow('adm-l', 12, 'admin', { user_id: 'admin-user' });
const FLOOR = staffRow('flr-l', 12, 'floor');
const DEALER = staffRow('dlr-l', 12, 'dealer');
const OTHER_ROOM_MANAGER = staffRow('mgr-o', 99, 'manager');
const PLAYER = { id: '77777777-7777-4777-8777-777777777777', email: 'p@example.invalid' };
const POST_ID = 'post-1';

beforeEach(() => {
  const db = resetCmdj({
    commander_staff: [OWNER, MANAGER, MANAGER_2, ADMIN, FLOOR, DEALER, OTHER_ROOM_MANAGER],
    commander_activity_log: [],
    commander_members: [
      { id: 'mem-12', venue_id: 12, first_name: 'Ann', last_name: 'Lee', member_number: 'C-1', membership_status: 'active', comp_balance: 250, notes: 'vip' },
      { id: 'mem-99', venue_id: 99, first_name: 'Bob', last_name: 'Ray', member_number: 'X-1' },
    ],
    commander_clock_presets: [],
    commander_game_types: [{ id: 'gt-1', venue_id: 12, name: 'NLH', short_code: 'NLH', stakes: '1/3', min_buyin: 100, max_buyin: 500, is_active: true, sort_order: 1 }],
    commander_membership_plans: [],
    commander_venue_posts: [{ id: POST_ID, venue_id: 12, content: 'Hello', post_type: 'announcement' }],
    commander_venue_photos: [],
    commander_leads: [],
    commander_subscriptions: [{ venue_id: 12, owner_id: 'owner-user', stripe_customer_id: 'cus_1', tier: 'club', status: 'active' }],
    commander_table_ratings: [],
    commander_player_reputation: [],
    commander_time_clock: [
      { id: 'tc-mgr', venue_id: 12, staff_id: 'mgr-l', clock_in: '2026-12-09T16:00:00.000Z', clock_out: '2026-12-10T00:00:00.000Z', notes: '' },
    ],
    commander_player_sessions: [{ id: 'ps-1', venue_id: 12, player_id: PLAYER.id, check_in_at: '2026-12-10T10:00:00.000Z' }],
    commander_venue_settings: [{ venue_id: 12 }],
  }, {});
  installPinLimiter(db);
  harness.db.users['player-token'] = PLAYER;
});

const as = (staff) => staffHeader(staff);

describe('activity log POST', () => {
  it('restricted: a member of another room is refused', async () => {
    const res = await call(activity, { method: 'POST', headers: await as(FLOOR), body: { event_type: 'note', message: 'x', member_id: 'mem-99' } });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_activity_log).toHaveLength(0);
  });
  it('restricted: oversized metadata is refused', async () => {
    const res = await call(activity, { method: 'POST', headers: await as(FLOOR), body: { event_type: 'note', message: 'x', metadata: { blob: 'x'.repeat(10000) } } });
    expect(res.statusCode).toBe(400);
  });
  it('allowed: a member of the room with small metadata is stored', async () => {
    const res = await call(activity, { method: 'POST', headers: await as(FLOOR), body: { event_type: 'note', message: 'x', member_id: 'mem-12', metadata: { risk_score: 3 } } });
    expect(res.statusCode).toBe(201);
    expect(harness.db.tables.commander_activity_log[0].member_id).toBe('mem-12');
  });
});

describe('clock presets', () => {
  it('restricted: a dealer session cannot create a preset', async () => {
    const res = await call(clockPresets, { method: 'POST', headers: await as(DEALER), body: { name: 'Mine' } });
    expect(res.statusCode).toBe(403);
    expect(harness.db.tables.commander_clock_presets).toHaveLength(0);
  });
  it('allowed: floor creates a preset; a dealer still reads them', async () => {
    const res = await call(clockPresets, { method: 'POST', headers: await as(FLOOR), body: { name: 'Main TV' } });
    expect(res.statusCode).toBe(201);
    const read = await call(clockPresets, { method: 'GET', headers: await as(DEALER) });
    expect(read.statusCode).toBe(200);
  });
});

describe('game types', () => {
  it('restricted: a non-boolean is_active and a text sort_order are refused', async () => {
    const a = await call(gameTypes, { method: 'PUT', query: { id: 'gt-1' }, headers: await as(MANAGER), body: { is_active: 'nope' } });
    expect(a.statusCode).toBe(400);
    const b = await call(gameTypes, { method: 'PUT', query: { id: 'gt-1' }, headers: await as(MANAGER), body: { sort_order: { $gt: 1 } } });
    expect(b.statusCode).toBe(400);
    expect(harness.db.tables.commander_game_types[0].is_active).toBe(true);
  });
  it('restricted: a 5,000 character name is refused', async () => {
    const res = await call(gameTypes, { method: 'POST', headers: await as(MANAGER), body: { name: 'x'.repeat(5000), short_code: 'X', stakes: '1/2' } });
    expect(res.statusCode).toBe(400);
  });
  it('allowed: a number sent as text is stored as a number', async () => {
    const res = await call(gameTypes, { method: 'PUT', query: { id: 'gt-1' }, headers: await as(MANAGER), body: { sort_order: '4', is_active: false } });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_game_types[0].sort_order).toBe(4);
  });
});

describe('membership plans', () => {
  it('restricted: a floor read of a room with no plans writes nothing', async () => {
    const res = await call(plans, { method: 'GET', query: { venue_id: '12' }, headers: await as(FLOOR) });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_membership_plans).toHaveLength(0);
  });
  it('restricted: an unbounded description or price is refused', async () => {
    const a = await call(plans, { method: 'POST', query: { venue_id: '12' }, headers: await as(MANAGER), body: { tier: 'gold', name: 'Gold', description: 'x'.repeat(5000) } });
    expect(a.statusCode).toBe(400);
    const b = await call(plans, { method: 'POST', query: { venue_id: '12' }, headers: await as(MANAGER), body: { tier: 'gold', name: 'Gold', price_monthly: 1e12 } });
    expect(b.statusCode).toBe(400);
    expect(harness.db.tables.commander_membership_plans).toHaveLength(0);
  });
  it('allowed: a manager read seeds the default plans', async () => {
    const res = await call(plans, { method: 'GET', query: { venue_id: '12' }, headers: await as(MANAGER) });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_membership_plans.length).toBeGreaterThan(0);
  });
});

describe('venue posts and photos', () => {
  it('restricted: a javascript: image address is refused', async () => {
    const res = await call(venuePosts, { method: 'POST', query: { id: '12' }, headers: await as(MANAGER), body: { content: 'Hi', image_urls: ['javascript:alert(1)'] } });
    expect(res.statusCode).toBe(400);
  });
  it('restricted: an edit with a data: video address or huge content is refused', async () => {
    const a = await call(venuePost, { method: 'PUT', query: { id: '12', postId: POST_ID }, headers: await as(MANAGER), body: { video_url: 'data:text/html,<b>x</b>' } });
    expect(a.statusCode).toBe(400);
    const b = await call(venuePost, { method: 'PUT', query: { id: '12', postId: POST_ID }, headers: await as(MANAGER), body: { content: 'x'.repeat(6000) } });
    expect(b.statusCode).toBe(400);
    expect(harness.db.tables.commander_venue_posts[0].content).toBe('Hello');
  });
  it('restricted: another room\'s manager cannot edit the post', async () => {
    const res = await call(venuePost, { method: 'PUT', query: { id: '12', postId: POST_ID }, headers: await as(OTHER_ROOM_MANAGER), body: { content: 'Taken' } });
    expect(res.statusCode).toBe(403);
  });
  it('allowed: the room manager edits the post', async () => {
    const res = await call(venuePost, { method: 'PUT', query: { id: '12', postId: POST_ID }, headers: await as(MANAGER), body: { content: 'Updated', image_urls: ['https://cdn.example.invalid/a.png'] } });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_venue_posts[0].content).toBe('Updated');
  });
  it('restricted: a 5,000 character photo caption is refused', async () => {
    const res = await call(venuePhotos, { method: 'POST', query: { id: '12' }, headers: await as(MANAGER), body: { url: 'https://cdn.example.invalid/p.jpg', caption: 'x'.repeat(5000) } });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_venue_photos).toHaveLength(0);
  });
});

describe('leads', () => {
  it('restricted: the durable network limit is applied and fails closed', async () => {
    harness.db.rpcHandlers.fn_rate_limit_hit = () => ({ data: null, error: { message: 'down' } });
    const res = await call(leads, { method: 'POST', headers: { 'x-forwarded-for': '198.51.100.7' }, body: { email: 'a@example.invalid' } });
    expect(res.statusCode).toBe(503);
    expect(harness.db.tables.commander_leads).toHaveLength(0);
  });
  it('restricted: the 21st lead from one network in an hour is refused', async () => {
    let last;
    for (let i = 0; i < 21; i += 1) {
      last = await call(leads, { method: 'POST', headers: { 'x-forwarded-for': '198.51.100.8' }, body: { email: `n${i}@example.invalid` } });
    }
    expect(last.statusCode).toBe(429);
  });
  it('restricted: an unbounded referrer is refused', async () => {
    const res = await call(leads, { method: 'POST', headers: { 'x-forwarded-for': '198.51.100.9' }, body: { email: 'b@example.invalid', referrer: 'x'.repeat(5000) } });
    expect(res.statusCode).toBe(400);
  });
});

describe('billing portal', () => {
  it('restricted: a venue admin without manage_billing cannot open the owner\'s billing portal', async () => {
    const res = await call(manageSubscription, { method: 'POST', headers: { ...(await as(ADMIN)), host: 'commander.smarter.poker' }, body: {} });
    expect(res.statusCode).toBe(403);
  });
  it('allowed: the billing owner opens it', async () => {
    const res = await call(manageSubscription, { method: 'POST', headers: { ...(await as(OWNER)), host: 'commander.smarter.poker' }, body: {} });
    expect(res.statusCode).toBe(200);
  });
});

describe('table ratings', () => {
  it('restricted: a score that is not a whole number from 1 to 5 is refused', async () => {
    const res = await call(tableRatings, { method: 'POST', headers: { authorization: 'Bearer player-token' }, body: { venue_id: 12, table_number: 3, action_level: 'abc', friendliness: 3, pace: 3 } });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_table_ratings).toHaveLength(0);
  });
  it('allowed: a non-number days answers with the default window', async () => {
    const res = await call(tableRatings, { method: 'GET', query: { venue_id: '12', days: 'abc' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.period_days).toBe(30);
  });
});

describe('player reputation', () => {
  it('restricted: a dealer session cannot read reputation', async () => {
    const res = await call(reputation, { method: 'GET', query: { venue_id: '12' }, headers: await as(DEALER) });
    expect(res.statusCode).toBe(403);
  });
});

describe('member duplicates', () => {
  it('restricted: a duplicate answer names the member without the whole row', async () => {
    const res = await call(members, { method: 'POST', headers: await as(FLOOR), body: { venue_id: 12, first_name: 'Ann', last_name: 'Lee', waiver_accepted: true } });
    expect(res.statusCode).toBe(200);
    expect(res.body.duplicate).toBe(true);
    expect(res.body.data.member.id).toBe('mem-12');
    expect(res.body.data.member.comp_balance).toBeUndefined();
    expect(res.body.data.member.notes).toBeUndefined();
  });
});

describe('timecard corrections', () => {
  it('restricted: a manager cannot change the times on their own timecard', async () => {
    const res = await call(timeClock, { method: 'PATCH', headers: await as(MANAGER), body: { id: 'tc-mgr', venue_id: 12, clock_out: '2026-12-10T06:00:00.000Z' } });
    expect(res.statusCode).toBe(403);
    expect(harness.db.tables.commander_time_clock[0].clock_out).toBe('2026-12-10T00:00:00.000Z');
  });
  it('restricted: a time that is not a time, or in the future, is refused', async () => {
    const a = await call(timeClock, { method: 'PATCH', headers: await as(MANAGER_2), body: { id: 'tc-mgr', venue_id: 12, clock_out: 'whenever' } });
    expect(a.statusCode).toBe(400);
    const b = await call(timeClock, { method: 'PATCH', headers: await as(MANAGER_2), body: { id: 'tc-mgr', venue_id: 12, clock_out: '2099-01-01T00:00:00.000Z' } });
    expect(b.statusCode).toBe(400);
  });
  it('allowed: another manager corrects it', async () => {
    const res = await call(timeClock, { method: 'PATCH', headers: await as(MANAGER_2), body: { id: 'tc-mgr', venue_id: 12, clock_out: '2026-12-10T01:00:00.000Z' } });
    expect(res.statusCode).toBe(200);
  });
});

describe('player session stats', () => {
  it('restricted: a text or negative buy-in is refused', async () => {
    const a = await call(playerSession, { method: 'PATCH', query: { id: 'ps-1' }, headers: await as(FLOOR), body: { total_buyin: 'lots' } });
    expect(a.statusCode).toBe(400);
    const b = await call(playerSession, { method: 'PATCH', query: { id: 'ps-1' }, headers: await as(FLOOR), body: { total_buyin: -50 } });
    expect(b.statusCode).toBe(400);
  });
  it('allowed: a numeric buy-in is stored as a number', async () => {
    const res = await call(playerSession, { method: 'PATCH', query: { id: 'ps-1' }, headers: await as(FLOOR), body: { total_buyin: '300' } });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_player_sessions[0].total_buyin).toBe(300);
  });
});
