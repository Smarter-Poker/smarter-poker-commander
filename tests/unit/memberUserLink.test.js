/**
 * Club member to Smarter.Poker player account linking (commander_members.user_id).
 * Exercises the real API handlers against the in-memory database:
 *  - GET/PUT /api/members/[id] (link, relink, unlink, role guard, duplicate guard, 404/400)
 *  - GET /api/members/profiles-search (role guard, parameterized search, privacy, linked_member badge)
 *  - GET /api/members/search (includes user_id)
 *  - POST /api/notifications/send (direct push/in_app to linked member by member.id or user_id,
 *    unlinked member never writes member UUID into profiles FK, seated broadcast includes user_id)
 *  - Source wiring contracts (churn-prediction, members/[id].js lazy import, schema manifest)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { resetCmdi, routePath } from './helpers/cmdiHarness';

const webPushCalls = [];
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/webPushSender', () => ({
  isWebPushConfigured: () => true,
  sendWebPushToPlayer: vi.fn(async (_sb, args) => {
    webPushCalls.push(args);
    return { sent: 1, failed: 0 };
  }),
  sendWebPushToVenue: vi.fn(async () => ({ sent: 0, failed: 0 })),
}));
vi.mock('../../src/lib/commander/emailSender', () => ({
  emailConfigured: () => true,
  sendCommanderEmail: vi.fn(async () => ({ ok: true, id: 're_link' })),
}));
vi.mock('../../src/lib/commander/twilio', () => ({
  isTwilioConfigured: () => true,
  sendSMS: vi.fn(async () => ({ success: true, messageId: 'SM_link' })),
}));

const { default: memberDetail } = await import(routePath('pages/api/members/[id].js'));
const { default: profilesSearch } = await import(routePath('pages/api/members/profiles-search.js'));
const { default: memberSearch } = await import(routePath('pages/api/members/search.js'));
const { default: sendNotif } = await import(routePath('pages/api/notifications/send.js'));

const MANAGER = staffRow('mgr-link', 12, 'manager');
const DEALER = staffRow('dlr-link', 12, 'dealer');
const OTHER_MANAGER = staffRow('mgr-other', 99, 'manager');

const MEMBER_A = '11111111-1111-4111-8111-111111111111';
const MEMBER_B = '22222222-2222-4222-8222-222222222222';
const MEMBER_OTHER_VENUE = '33333333-3333-4333-8333-333333333333';
const HORSE_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HORSE_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MISSING_PROFILE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

beforeEach(() => {
  webPushCalls.length = 0;
  const db = resetCmdi({
    commander_staff: [MANAGER, DEALER, OTHER_MANAGER],
    profiles: [
      { id: HORSE_1, username: 'lucky_ace', display_name: 'Lucky Ace', full_name: 'Alice Horse', avatar_url: 'https://cdn.example/a.png', email: 'secret-a@example.com', phone: '5550001111' },
      { id: HORSE_2, username: 'river_king', display_name: 'River King', full_name: 'Bob Horse', avatar_url: null, email: 'secret-b@example.com', phone: '5550002222' },
    ],
    commander_members: [
      { id: MEMBER_A, venue_id: 12, user_id: HORSE_1, member_number: 'M-101', first_name: 'Alice', last_name: 'Club', email: 'alice@club.test', phone: '(502) 555-0199', membership_status: 'active', membership_tier: 'monthly', qr_code: 'QR-A' },
      { id: MEMBER_B, venue_id: 12, user_id: null, member_number: 'M-102', first_name: 'Bob', last_name: 'Walkin', email: 'bob@club.test', phone: null, membership_status: 'active', membership_tier: 'standard', qr_code: 'QR-B' },
      { id: MEMBER_OTHER_VENUE, venue_id: 99, user_id: null, member_number: 'M-201', first_name: 'Carol', last_name: 'Other', email: null, phone: null, membership_status: 'active', membership_tier: 'standard', qr_code: 'QR-C' },
    ],
    commander_table_sessions: [
      { id: 'ts-1', venue_id: 12, member_id: MEMBER_A, status: 'active' },
    ],
    commander_notifications: [],
    commander_player_sessions: [],
    commander_waitlist: [],
    commander_games: [],
    commander_seats: [],
  });
  db.tables.hub_listed_profiles = db.tables.profiles.slice();
  installPinLimiter(db);
  db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: false, error: null });
});

describe('GET & PUT /api/members/[id] player account linking', () => {
  it('GET returns linked_profile without exposing profile email or phone', async () => {
    const res = await call(memberDetail, {
      method: 'GET',
      query: { id: MEMBER_A },
      headers: await staffHeader(MANAGER),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.member.user_id).toBe(HORSE_1);
    expect(res.body.data.linked_profile).toEqual({
      id: HORSE_1,
      username: 'lucky_ace',
      display_name: 'Lucky Ace',
      full_name: 'Alice Horse',
      display_full_name: 'Alice Horse',
      avatar_url: 'https://cdn.example/a.png',
      birth_month_year: null,
    });
    expect(res.body.data.linked_profile.email).toBeUndefined();
    expect(res.body.data.linked_profile.phone).toBeUndefined();
  });

  it('PUT links, refuses duplicates in the same room, allows another room, and unlinks', async () => {
    // Link MEMBER_B to HORSE_2
    const linkRes = await call(memberDetail, {
      method: 'PUT',
      query: { id: MEMBER_B },
      headers: await staffHeader(MANAGER),
      body: { user_id: HORSE_2 },
    });
    expect(linkRes.statusCode).toBe(200);
    expect(linkRes.body.data.member.user_id).toBe(HORSE_2);
    expect(linkRes.body.data.linked_profile.username).toBe('river_king');

    // Duplicate link in same venue (HORSE_1 is already on MEMBER_A)
    const dupRes = await call(memberDetail, {
      method: 'PUT',
      query: { id: MEMBER_B },
      headers: await staffHeader(MANAGER),
      body: { user_id: HORSE_1 },
    });
    expect(dupRes.statusCode).toBe(409);

    // Same HORSE_1 in a different venue is allowed
    const crossVenueRes = await call(memberDetail, {
      method: 'PUT',
      query: { id: MEMBER_OTHER_VENUE },
      headers: await staffHeader(OTHER_MANAGER),
      body: { user_id: HORSE_1 },
    });
    expect(crossVenueRes.statusCode).toBe(200);
    expect(crossVenueRes.body.data.member.user_id).toBe(HORSE_1);

    // Unlink MEMBER_B
    const unlinkRes = await call(memberDetail, {
      method: 'PUT',
      query: { id: MEMBER_B },
      headers: await staffHeader(MANAGER),
      body: { user_id: null },
    });
    expect(unlinkRes.statusCode).toBe(200);
    expect(unlinkRes.body.data.member.user_id).toBeNull();
    expect(unlinkRes.body.data.linked_profile).toBeNull();
  });

  it('PUT refuses dealer role, invalid UUIDs, and unknown profiles', async () => {
    const roleRes = await call(memberDetail, {
      method: 'PUT',
      query: { id: MEMBER_B },
      headers: await staffHeader(DEALER),
      body: { user_id: HORSE_2 },
    });
    expect(roleRes.statusCode).toBe(403);

    const badRes = await call(memberDetail, {
      method: 'PUT',
      query: { id: MEMBER_B },
      headers: await staffHeader(MANAGER),
      body: { user_id: 'not-a-uuid' },
    });
    expect(badRes.statusCode).toBe(400);

    const missingRes = await call(memberDetail, {
      method: 'PUT',
      query: { id: MEMBER_B },
      headers: await staffHeader(MANAGER),
      body: { user_id: MISSING_PROFILE },
    });
    expect(missingRes.statusCode).toBe(404);
  });
});

describe('GET /api/members/profiles-search and /api/members/search', () => {
  it('searches profiles by text or UUID, marks already-linked members, and hides email/phone', async () => {
    const res = await call(profilesSearch, {
      method: 'GET',
      query: { q: 'lucky' },
      headers: await staffHeader(MANAGER),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.profiles).toHaveLength(1);
    const p = res.body.data.profiles[0];
    expect(p.id).toBe(HORSE_1);
    expect(p.email).toBeUndefined();
    expect(p.phone).toBeUndefined();
    expect(p.linked_member).toEqual({ id: MEMBER_A, name: 'Alice Club', member_number: 'M-101' });

    const byIdRes = await call(profilesSearch, {
      method: 'GET',
      query: { q: HORSE_2 },
      headers: await staffHeader(MANAGER),
    });
    expect(byIdRes.statusCode).toBe(200);
    expect(byIdRes.body.data.profiles[0].linked_member).toBeNull();
  });

  it('keeps retired accounts out of direct UUID, text and local searches', async () => {
    const tables = harness.db.tables;
    tables.commander_members[0].commander_unlisted = true;
    tables.hub_listed_profiles = tables.hub_listed_profiles.filter(p => p.id !== HORSE_2);
    for (const q of [HORSE_1, 'lucky', HORSE_2, 'river']) {
      const res = await call(profilesSearch, { method: 'GET', query: { q }, headers: await staffHeader(MANAGER) });
      expect(res.statusCode).toBe(200);
      expect(res.body.data.profiles).toEqual([]);
    }
    const local = await call(memberSearch, { method: 'GET', query: { q: 'Alice', venue_id: '12' }, headers: await staffHeader(MANAGER) });
    expect(local.statusCode).toBe(200);
    expect(local.body.data).toEqual([]);
  });

  it('refuses dealer role on profiles-search', async () => {
    const res = await call(profilesSearch, {
      method: 'GET',
      query: { q: 'lucky' },
      headers: await staffHeader(DEALER),
    });
    expect(res.statusCode).toBe(403);
  });

  it('members/search returns user_id on club member rows', async () => {
    const res = await call(memberSearch, {
      method: 'GET',
      query: { q: 'Alice', venue_id: '12' },
      headers: await staffHeader(MANAGER),
    });
    expect(res.statusCode).toBe(200);
    const hit = res.body.data.find((m) => m.id === MEMBER_A);
    expect(hit).toBeTruthy();
    expect(hit.user_id).toBe(HORSE_1);
  });
});

describe('POST /api/notifications/send delivers push & in-app via commander_members.user_id', () => {
  it('direct send by member.id resolves player_id to linked user_id and delivers web push', async () => {
    const res = await call(sendNotif, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { player_id: MEMBER_A, type: 'custom', channels: ['push', 'in_app'], message: 'Seat Ready' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.sent_count).toBe(2);
    expect(res.body.data.failed_count).toBe(0);
    expect(webPushCalls).toHaveLength(1);
    expect(webPushCalls[0].playerId).toBe(HORSE_1);
    const rows = harness.db.tables.commander_notifications;
    expect(rows.every((r) => r.player_id === HORSE_1)).toBe(true);
    expect(rows.every((r) => r.metadata?.member_id === MEMBER_A)).toBe(true);
  });

  it('direct send by linked user_id also matches the room member and roster contact', async () => {
    const res = await call(sendNotif, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { player_id: HORSE_1, type: 'custom', channels: ['push', 'email'], message: 'High Hand Winner' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.sent_count).toBe(2);
    const rows = harness.db.tables.commander_notifications;
    expect(rows.every((r) => r.player_id === HORSE_1)).toBe(true);
    expect(rows.some((r) => r.metadata?.email === 'alice@club.test')).toBe(true);
  });

  it('unlinked member stores player_id=null and fails push honestly with No Player Account For Push', async () => {
    const res = await call(sendNotif, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { player_id: MEMBER_B, type: 'custom', channels: ['push'], message: 'Seat Ready' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.sent_count).toBe(0);
    expect(res.body.data.failed_count).toBe(1);
    expect(webPushCalls).toHaveLength(0);
    const row = harness.db.tables.commander_notifications[0];
    expect(row.player_id).toBeNull();
    expect(row.status).toBe('failed');
    expect(row.metadata.error).toBe('No Player Account For Push');
  });

  it('seated broadcast resolves linked user_id from active commander_table_sessions', async () => {
    const res = await call(sendNotif, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { target: 'seated', type: 'announcement', channels: ['push'], message: 'Dinner Break' },
    });
    expect(res.statusCode).toBe(200);
    expect(webPushCalls).toHaveLength(1);
    expect(webPushCalls[0].playerId).toBe(HORSE_1);
  });
});

describe('wiring contracts for commander_members.user_id', () => {
  const ROOT = process.cwd();
  const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

  it('churn-prediction selects user_id on commander_members', () => {
    expect(read('pages/api/ai/churn-prediction.js')).toMatch(/\.from\('commander_members'\)[\s\S]{0,120}user_id/);
  });

  it('members/[id].js lazy-loads LinkedPlayerAccountCard with ssr: false', () => {
    expect(read('pages/commander/members/[id].js')).toMatch(
      /dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/\.\.\/src\/components\/commander\/members\/LinkedPlayerAccountCard['"]\),\s*\{\s*ssr:\s*false\s*\}\s*\)/
    );
  });

  it('commander-schema-manifest.json declares commander_members.user_id', () => {
    const manifest = JSON.parse(read('scripts/ci/commander-schema-manifest.json'));
    expect(manifest.tables.commander_members.user_id).toBe('string | null');
  });
});
