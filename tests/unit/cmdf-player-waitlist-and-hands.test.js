/**
 * Route audit 2026-12-10 (CMD-F), the player-facing fixes:
 *  - POST /api/waitlist/public-join took the phone from the request, so a
 *    signed-in player could list any number (texted on call, written to a
 *    member row). The number is now the caller's own verified one.
 *  - GET /api/waitlist/[id] sent the full player name to anyone holding the
 *    entry id. Anyone but staff, the entry's account or the holder of the
 *    entry's link now gets the public alias.
 *  - POST /api/waitlist/checkin signed floor codes with a constant when the
 *    environment secret was missing. With no secret nothing is signed and a
 *    signed code is answered 503.
 *  - GET /api/hands/sessions listed every room's recent closed games to any
 *    signed-in player. It lists the games the caller held a seat in.
 *  - GET /api/hands/game/[gameId] and /api/services/my took an unbounded
 *    page size from the request.
 * Real handlers, real auth.js, in-memory database.
 * Pre-fix run: CMDF_PRE=1 (see helpers/cmdfHarness.js).
 */
import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { routePath } from './helpers/cmdfHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
vi.mock('../../src/lib/commander/errorMonitoring', () => ({ captureException: vi.fn() }));
vi.mock('../../src/lib/commander/twilio', () => ({ isTwilioConfigured: () => false, sendSMS: vi.fn(async () => ({ success: true })) }));

const load = async (p) => import(routePath(p));
const { default: publicJoin } = await load('../../pages/api/waitlist/public-join.js');
const { default: entryRoute } = await load('../../pages/api/waitlist/[id].js');
const checkinModule = await load('../../pages/api/waitlist/checkin.js');
const { default: handSessions } = await load('../../pages/api/hands/sessions.js');
const { default: gameHands } = await load('../../pages/api/hands/game/[gameId].js');
const { default: myServices } = await load('../../pages/api/services/my.js');
const { signWaitlistSelfToken } = await import('../../src/lib/commander/auth');

const BRUSH = staffRow('brush-a', 12, 'brush');
const ENTRY_ID = '7d0f3f0e-6c1a-4a53-9a51-0f6f8a1c2b3d';
const bearer = (t) => ({ authorization: `Bearer ${t}` });

/** Records the ranges a route asks for (the base builder has no range). */
function recordRanges() {
  const ranges = [];
  const db = harness.db;
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    b.range = (from, to) => { ranges.push({ table: name, from, to }); return b.limit(to - from + 1); };
    return b;
  };
  return ranges;
}

beforeEach(() => {
  resetWithExtras({
    commander_staff: [BRUSH],
    poker_venues: [{ id: 12, name: 'Room Twelve', commander_enabled: true, is_active: true }],
    commander_venue_settings: [{ venue_id: 12, room_open: true, desk_customization: {} }],
    profiles: [
      { id: 'user-verified', display_name: 'Vera Verified', phone: '+15550002222', phone_verified: true },
      { id: 'user-unverified', display_name: 'Uma Unverified', phone: '+15550003333', phone_verified: false },
      { id: 'user-nophone', display_name: 'Nora Nophone', phone: null, phone_verified: false },
    ],
    commander_waitlist: [
      { id: ENTRY_ID, venue_id: 12, game_type: 'nlh', stakes: '1/3', status: 'called', position: 1, player_name: 'Ada Lovelace', player_phone: '+15550001111', player_id: 'user-owner', created_at: '2026-12-10T10:00:00Z', checked_in_at: '2026-12-10T10:01:00Z' },
    ],
    commander_members: [],
    commander_tables: [{ id: 'test-table', table_number: 20, venue_id: 12, status: 'in_use', game_type: 'nlh', stakes: '2/5' }],
    commander_games: [
      { id: 'open-cash', table_id: 'test-table', venue_id: 12, status: 'running', game_type: 'nlh', stakes: '2/5' },
      { id: 'g-mine', status: 'closed', game_type: 'nlh', stakes: '1/3', started_at: '2026-12-09T20:00:00Z', closed_at: '2026-12-09T23:00:00Z', table_id: 'tb-1', commander_tables: { id: 'tb-1', table_number: 1, venue_id: 12, poker_venues: { id: 12, name: 'Room Twelve' } } },
      { id: 'g-other-room', status: 'closed', game_type: 'plo', stakes: '5/5', started_at: '2026-12-09T21:00:00Z', closed_at: '2026-12-09T23:30:00Z', table_id: 'tb-9', commander_tables: { id: 'tb-9', table_number: 9, venue_id: 99, poker_venues: { id: 99, name: 'Private Room Ninety-Nine' } } },
    ],
    commander_seats: [{ id: 's-1', game_id: 'g-mine', player_id: 'user-verified', seat_number: 2, status: 'left' }],
    commander_hand_history: [
      { id: 'h-1', game_id: 'g-mine', hand_number: 1, board: [], pot_size: 40 },
      { id: 'h-2', game_id: 'g-other-room', hand_number: 1, board: [], pot_size: 900 },
    ],
    commander_service_requests: [{ id: 'sr-1', player_id: 'user-verified', venue_id: 12, request_type: 'food', status: 'pending' }],
  });
  harness.db.users['t-verified'] = { id: 'user-verified', email: 'vera@example.test' };
  harness.db.users['t-unverified'] = { id: 'user-unverified', email: 'uma@example.test' };
  harness.db.users['t-nophone'] = { id: 'user-nophone', email: 'nora@example.test' };
  harness.db.users['t-authphone'] = { id: 'user-authphone', email: 'pat@example.test', phone: '+15550004444', phone_confirmed_at: '2026-01-01T00:00:00Z' };
  harness.db.users['t-owner'] = { id: 'user-owner', email: 'ada@example.test' };
  harness.db.users['t-stranger'] = { id: 'user-stranger', email: 'sam@example.test' };
});

const join = (token, extra = {}) => call(publicJoin, { method: 'POST', headers: bearer(token), body: { venue_id: 12, game_type: 'nlh', stakes: '2/5', ...extra } });
const joined = (userId) => harness.db.tables.commander_waitlist.find((r) => r.player_id === userId);
const VICTIM = '+15559998888';

describe('POST /api/waitlist/public-join: the phone is the caller\'s own verified phone', () => {
  it('restricted: a phone in the request is never listed (verified account phone wins)', async () => {
    const res = await join('t-verified', { player_phone: VICTIM });
    expect(res.statusCode).toBe(201);
    expect(joined('user-verified').player_phone).toBe('+15550002222');
    expect(JSON.stringify(harness.db.tables)).not.toContain(VICTIM);
  });

  it('restricted: a caller with no phone of their own cannot list somebody else\'s', async () => {
    const res = await join('t-nophone', { player_phone: VICTIM });
    expect(res.statusCode).toBe(201);
    expect(joined('user-nophone').player_phone).toBeNull();
    expect(harness.db.tables.commander_members.every((m) => m.phone !== VICTIM)).toBe(true);
    expect(JSON.stringify(harness.db.tables)).not.toContain(VICTIM);
  });

  it('restricted: a phone typed into the profile but never verified is not texted', async () => {
    const res = await join('t-unverified');
    expect(res.statusCode).toBe(201);
    expect(joined('user-unverified').player_phone).toBeNull();
  });

  it('restricted: a typed name is bounded', async () => {
    const res = await join('t-nophone', { player_name: `Nora\n${'x'.repeat(400)}` });
    expect(res.statusCode).toBe(201);
    expect(joined('user-nophone').player_name.length).toBeLessThanOrEqual(60);
    expect(joined('user-nophone').player_name).not.toMatch(/\n/);
  });

  it('allowed: the hub join (no name, no phone) lists the account name and verified phone', async () => {
    const res = await join('t-verified');
    expect(res.statusCode).toBe(201);
    expect(joined('user-verified')).toMatchObject({ player_name: 'Vera Verified', player_phone: '+15550002222', signup_method: 'web', status: 'waiting' });
    expect(res.body.data.status_token).toBeTruthy();
  });

  it('allowed: a phone the sign-in itself confirmed is used', async () => {
    const res = await join('t-authphone');
    expect(res.statusCode).toBe(201);
    expect(joined('user-authphone').player_phone).toBe('+15550004444');
  });

  it('allowed: the check-in page sends the member\'s first name and it is kept', async () => {
    const res = await join('t-verified', { player_name: 'Vera' });
    expect(res.statusCode).toBe(201);
    expect(joined('user-verified').player_name).toBe('Vera');
  });

  it.each([{ is_suppressed: true }, { canonical_venue_id: 64 }, { is_active: false }])('refuses a nonpublic room before writing %j', async change => {
    Object.assign(harness.db.tables.poker_venues[0], change);
    const res = await join('t-verified');
    expect(res.statusCode).toBe(404);
    expect(joined('user-verified')).toBeUndefined();
  });

  it('does not open an unavailable game by posting its name', async () => {
    const res = await join('t-verified', { game_type: 'plo', stakes: '25/50' });
    expect(res.statusCode).toBe(409);
    expect(joined('user-verified')).toBeUndefined();
  });

  it.each([
    ['PWL01', 400, 'ALREADY_ON_WAITLIST'],
    ['PWL02', 409, 'WAITLIST_FULL'],
    ['PWL03', 409, 'GAME_UNAVAILABLE'],
  ])('shows the authoritative signup conflict %s without reporting success', async (dbCode, status, code) => {
    const from = harness.db.client.from;
    harness.db.client.from = table => {
      const builder = from(table);
      if (table === 'commander_waitlist') {
        builder.insert = () => {
          builder.maybeSingle = async () => ({ data: null, error: { code: dbCode } });
          return builder;
        };
      }
      return builder;
    };
    const res = await join('t-verified');
    expect(res.statusCode).toBe(status);
    expect(res.body.error.code).toBe(code);
    expect(joined('user-verified')).toBeUndefined();
  });

  it('reports a failed game separately from entries actually inserted in a batch', async () => {
    harness.db.tables.commander_waitlist[0].created_at = new Date().toISOString();
    harness.db.uniqueKeys = { commander_waitlist: ['game_type', 'stakes'] }; // force just the 1/3 insert to fail
    const res = await join('t-verified', { games: [{ game_type: 'nlh', stakes: '2/5' }, { game_type: 'nlh', stakes: '1/3' }] });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.entries.map(entry => entry.stakes)).toEqual(['2/5']);
    expect(res.body.data.failed_games).toEqual([{ game_type: 'nlh', stakes: '1/3', code: 'DATABASE_ERROR' }]);
    expect(res.body.data.skipped_duplicates).toEqual([]);
  });

  it('unchanged: no token is 401', async () => {
    const res = await call(publicJoin, { method: 'POST', headers: {}, body: { venue_id: 12, game_type: 'nlh', stakes: '2/5' } });
    expect(res.statusCode).toBe(401);
  });
});

describe('GET /api/waitlist/[id]: the full name goes to staff, the account and the link holder only', () => {
  const get = (headers = {}) => call(entryRoute, { method: 'GET', query: { id: ENTRY_ID }, headers });

  it('restricted: a caller with only the entry id gets the public alias', async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.body.data.player_name).toBe('Ada L.');
    expect(JSON.stringify(res.body)).not.toContain('Lovelace');
    expect(res.body.data.player_phone).toBeUndefined();
  });

  it('restricted: another signed-in player gets the alias', async () => {
    const res = await get(bearer('t-stranger'));
    expect(res.body.data.player_name).toBe('Ada L.');
  });

  it('restricted: a wrong link key gets the alias', async () => {
    const res = await get({ 'x-waitlist-key': signWaitlistSelfToken('some-other-entry') });
    expect(res.body.data.player_name).toBe('Ada L.');
  });

  it('allowed: the holder of the entry link (the status page) still reads the name', async () => {
    const res = await get({ 'x-waitlist-key': signWaitlistSelfToken(ENTRY_ID) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.player_name).toBe('Ada Lovelace');
    expect(res.body.data.player_phone).toBeUndefined();
  });

  it('allowed: the entry\'s own account and the room\'s staff get the full row', async () => {
    const own = await get(bearer('t-owner'));
    expect(own.body.data).toMatchObject({ player_name: 'Ada Lovelace', player_phone: '+15550001111' });
    const staff = await get(await staffHeader(BRUSH));
    expect(staff.body.data).toMatchObject({ player_name: 'Ada Lovelace', player_phone: '+15550001111' });
  });
});

describe('POST /api/waitlist/checkin: no constant signing secret', () => {
  const prior = process.env.SUPABASE_JWT_SECRET;
  afterEach(() => { if (prior === undefined) delete process.env.SUPABASE_JWT_SECRET; else process.env.SUPABASE_JWT_SECRET = prior; });
  const constantCode = (venueId) => `CMD-FLOOR-${venueId}-${crypto.createHmac('sha256', 'commander-floor-qr').update(`floor-qr:${venueId}`).digest('hex').slice(0, 12).toUpperCase()}`;
  const checkin = (qr) => call(checkinModule.default, { method: 'POST', headers: {}, body: { waitlist_id: ENTRY_ID, venue_id: 12, action: 'checkin', k: signWaitlistSelfToken(ENTRY_ID), qr_token: qr } });

  it('restricted: with no secret, the code signed with the old constant is refused with 503', async () => {
    delete process.env.SUPABASE_JWT_SECRET;
    expect(checkinModule.verifyFloorQrToken(constantCode(12), 12)).toBe(false);
    const res = await checkin(constantCode(12));
    expect(res.statusCode).toBe(503);
    expect(res.body.error.code).toBe('FLOOR_CODE_UNAVAILABLE');
  });

  it('restricted: with no secret, nothing is signed', () => {
    delete process.env.SUPABASE_JWT_SECRET;
    expect(checkinModule.generateVenueFloorQrToken(12)).toBeNull();
  });

  it('restricted: with a secret, the old constant code is an ordinary wrong code', async () => {
    process.env.SUPABASE_JWT_SECRET = 'cmdf-test-jwt-secret';
    const res = await checkin(constantCode(12));
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('INVALID_QR_TOKEN');
  });

  it('allowed: with a secret, the signed code of the room checks in', async () => {
    process.env.SUPABASE_JWT_SECRET = 'cmdf-test-jwt-secret';
    const res = await checkin(checkinModule.generateVenueFloorQrToken(12));
    expect(res.statusCode).toBe(200);
  });

  it('unchanged: the printed floor code still checks in, secret or not', async () => {
    delete process.env.SUPABASE_JWT_SECRET;
    const res = await checkin('SMARTER-CHECKIN-12');
    expect(res.statusCode).toBe(200);
  });
});

describe('GET /api/hands/sessions: only games the caller held a seat in', () => {
  it('restricted: a player who never sat anywhere is shown no sessions', async () => {
    const res = await call(handSessions, { method: 'GET', headers: bearer('t-stranger') });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.sessions).toEqual([]);
  });

  it('restricted: another room\'s game is not listed as the caller\'s', async () => {
    const res = await call(handSessions, { method: 'GET', headers: bearer('t-verified') });
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('Private Room Ninety-Nine');
  });

  it('allowed: the game the caller sat in is listed', async () => {
    const res = await call(handSessions, { method: 'GET', headers: bearer('t-verified') });
    expect(res.body.data.sessions).toHaveLength(1);
    expect(res.body.data.sessions[0]).toMatchObject({ game_id: 'g-mine', venue_name: 'Room Twelve', hands_played: 1 });
  });
});

describe('page sizes are bounded', () => {
  it('restricted: /hands/game/[gameId] reads at most 100 hands a page', async () => {
    const ranges = recordRanges();
    const res = await call(gameHands, { method: 'GET', query: { gameId: 'g-mine', limit: '5000000', offset: '-40' }, headers: bearer('t-verified') });
    expect(res.statusCode).toBe(200);
    expect(ranges).toEqual([{ table: 'commander_hand_history', from: 0, to: 99 }]);
  });

  it('restricted: /services/my reads at most 100 requests a page', async () => {
    const ranges = recordRanges();
    const res = await call(myServices, { method: 'GET', query: { limit: '5000000' }, headers: bearer('t-verified') });
    expect(res.statusCode).toBe(200);
    expect(ranges).toEqual([{ table: 'commander_service_requests', from: 0, to: 99 }]);
    expect(res.body.data.limit).toBe(100);
  });

  it('allowed: the hub pages\' own page sizes are unchanged', async () => {
    const ranges = recordRanges();
    await call(gameHands, { method: 'GET', query: { gameId: 'g-mine', limit: '50' }, headers: bearer('t-verified') });
    await call(myServices, { method: 'GET', query: {}, headers: bearer('t-verified') });
    expect(ranges).toEqual([
      { table: 'commander_hand_history', from: 0, to: 49 },
      { table: 'commander_service_requests', from: 0, to: 19 },
    ]);
  });
});

describe('seated players and stale operator actions', () => {
  it.each([
    ['DELETE', {}],
    ['PATCH', { status:'no_show' }],
    ['PATCH', { status:'waiting', expected_status:'removed' }],
  ])('rejects stale %s without changing a seated row or writing departure history', async (method, body) => {
    const row = harness.db.tables.commander_waitlist[0];
    row.status = 'seated';
    const result = await call(entryRoute, { method, query: {id: ENTRY_ID}, body, headers: await staffHeader(BRUSH) });
    expect(result.statusCode).toBe(409);
    expect(row.status).toBe('seated');
    expect(harness.db.tables.commander_waitlist_history || []).toHaveLength(0);
  });
});
