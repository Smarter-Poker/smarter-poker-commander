/**
 * Wave 2 (2026-12-08): two public GETs ran the arrival-hold sweep, a write to
 * every overdue entry of the room, for any caller:
 *   GET /api/waitlist/venue/[venueId]   (the public waiting list)
 *   GET /api/waitlist/[id]              (anyone holding an entry id)
 * A reader with no authority over the room now gets the same answer computed
 * without a write. Real handlers, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, rateLimit: () => ({ ok: true }), provenCallerKey: () => null, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}), AuditActions: {} }));
vi.mock('../../src/lib/commander/waitEstimate', async (orig) => ({ ...(await orig()), estimateWaitMinutes: () => 10, venueMinutesPerPosition: async () => 10 }));

const timeoutSms = vi.hoisted(() => vi.fn(async () => ({ success: true })));
vi.mock('../../src/lib/commander/twilio', () => ({ isTwilioConfigured: () => true, sendSMS: timeoutSms }));

const { default: venueList } = await import(process.env.W2C_WL_VENUE || '../../pages/api/waitlist/venue/[venueId].js');
const { default: entry } = await import(process.env.W2C_WL_ID || '../../pages/api/waitlist/[id].js');

const BRUSH_A = staffRow('brush-a', 12, 'brush');
const BRUSH_B = staffRow('brush-b', 34, 'brush');
const minutesAgo = (m) => new Date(Date.now() - m * 60000).toISOString();
const row = (id) => harness.db.tables.commander_waitlist.find((r) => r.id === id);
const waitlistWrites = () => harness.db.writes.filter((w) => w.table === 'commander_waitlist');

beforeEach(() => {
  harness.reset({
    commander_staff: [BRUSH_A, BRUSH_B],
    poker_venues: [{ id: 12, is_active: true }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {}, room_open: true, call_timeout_minutes: 10 }],
    commander_waitlist: [
      { id: 'overdue', hold_expires_at: minutesAgo(30), venue_id: 12, game_type: 'NLH', stakes: '1/3', status: 'waiting', signup_method: 'phone', notes: null, checked_in_at: null, created_at: minutesAgo(90), player_name: 'Olive Overdue', player_id: 'user-overdue', position: 1 },
      { id: 'walkin', venue_id: 12, game_type: 'NLH', stakes: '1/3', status: 'waiting', signup_method: 'walk_in', notes: null, checked_in_at: null, created_at: minutesAgo(90), player_name: 'Wally Walkin', player_id: null, position: 2 },
      { id: 'fresh', hold_expires_at: minutesAgo(-55), venue_id: 12, game_type: 'NLH', stakes: '1/3', status: 'waiting', signup_method: 'phone', notes: null, checked_in_at: null, created_at: minutesAgo(5), player_name: 'Fran Fresh', player_id: null, position: 3 },
    ],
  });
  harness.db.users['token-overdue'] = { id: 'user-overdue' };
});

const aliases = (res) => res.body.data.waitlists.flatMap((w) => w.players.map((p) => p.alias));

describe('GET /api/waitlist/venue/[venueId]', () => {
  it.each([{ is_suppressed: true }, { canonical_venue_id: 34 }, { is_active: false }])('keeps nonpublic rooms and their options private %j', async change => {
    Object.assign(harness.db.tables.poker_venues[0], change);
    const res = await call(venueList, { query: { venueId: '12', mobile_access: '1' } });
    expect(res.statusCode).toBe(404);
    expect(res.body.data).toBeUndefined();
    expect(waitlistWrites()).toEqual([]);
  });

  it('bases the QR mode on an actual joinable mobile option', async () => {
    const readMode = async () => (await call(venueList, { query: { venueId: '12', mobile_access: '1' } })).body.data.mobile_waitlist_mode;
    expect(await readMode()).toBe('view');
    harness.db.tables.poker_venues[0].commander_enabled = true;
    expect(await readMode()).toBe('join'); // A public queue is already open.
    harness.db.tables.commander_waitlist = [];
    harness.db.tables.commander_tables = [{ id: 'p', venue_id: 12, table_number: 6, status: 'in_use', game_type: 'PLO', stakes: '5/10' }];
    harness.db.tables.commander_games = [{ id: 'g', table_id: 'p', venue_id: 12, status: 'closed', game_type: 'PLO', stakes: '5/10' }];
    expect(await readMode()).toBe('view');
    harness.db.tables.commander_games[0].status = 'waiting';
    expect(await readMode()).toBe('join');
    harness.db.tables.commander_venue_settings[0].room_open = false;
    expect(await readMode()).toBe('view');
  });

  it('reports the reason and distinguishes active seats from stale and tournament tables', async () => {
    const info = async () => (await call(venueList, { query: { venueId: '12', mobile_access: '1' } })).body.data;
    harness.db.tables.poker_venues[0].commander_enabled = true;
    harness.db.tables.commander_waitlist = [];
    harness.db.tables.commander_tables = [
      { id: 'cash', venue_id: 12, table_number: 2, status: 'in_use', game_type: 'nlh', stakes: '2/5' },
      { id: 'tournament', venue_id: 12, table_number: 3, status: 'in_use', tournament_id: 14, game_type: 'plo', stakes: '5/10' },
    ];
    harness.db.tables.commander_table_sessions = [
      { venue_id: 12, table_number: 2, status: 'active', started_at: minutesAgo(24 * 60 + 5) },
      { venue_id: 12, table_number: 3, status: 'active', started_at: minutesAgo(5) },
    ];
    expect(await info()).toMatchObject({ mobile_waitlist_mode: 'view', mobile_waitlist_reason: 'no_games', mobile_games: [] });
    harness.db.tables.commander_table_sessions[0].started_at = minutesAgo(20);
    expect(await info()).toMatchObject({ mobile_waitlist_mode: 'join', mobile_games: [{ game_type: 'NLH', stakes: '2/5', kind: 'running' }] });
    harness.db.tables.commander_waitlist = [{ venue_id: 12, game_type: 'plo', stakes: '2/2', created_at: minutesAgo(5), status: 'waiting' }];
    harness.db.tables.commander_venue_settings[0].max_waitlist_size = 1;
    const full = await info();
    expect(full.mobile_waitlist_mode).toBe('view');
    expect(full.mobile_waitlist_reason).toBe('full');
    // The join picker also carries the room's name for each game (the desk's rule; the code and stakes when unnamed).
    expect(full.mobile_games).toContainEqual({ game_type: 'PLO', stakes: '2/2', kind: 'interest', title: 'PLO 2/2' });
    const stale = harness.db.tables.commander_waitlist[0];
    stale.hold_expires_at = minutesAgo(1);
    harness.db.tables.commander_waitlist.push({ ...stale, status: 'called', hold_expires_at: null, call_expires_at: minutesAgo(1) });
    expect(await info()).toMatchObject({ mobile_waitlist_mode: 'join', mobile_waitlist_reason: 'open' });
    stale.hold_expires_at = minutesAgo(-10);
    expect(await info()).toMatchObject({ mobile_waitlist_reason: 'full' });
  });

  it('offers a running cash game attested by a seat beyond an initial read window', async () => {
    harness.db.tables.poker_venues[0].commander_enabled = true;
    harness.db.tables.commander_waitlist = [];
    harness.db.tables.commander_tables = [{ id: 'cash', venue_id: 12, table_number: 999, status: 'in_use', game_type: 'PLO', stakes: '2/5' }];
    harness.db.tables.commander_table_sessions = Array.from({ length: 501 }, (_, i) => ({
      id: `session-${String(i).padStart(3, '0')}`, venue_id: 12, table_number: i === 500 ? 999 : 1,
      status: 'active', started_at: minutesAgo(5),
    }));
    const res = await call(venueList, { query: { venueId: '12', mobile_access: '1' } });
    expect(res.body.data).toMatchObject({
      mobile_waitlist_mode: 'join', mobile_games: [{ game_type: 'PLO', stakes: '2/5', kind: 'running' }],
    });
  });

  it.each([null, Infinity])('treats a missing or invalid capacity count as unavailable', async count => {
    const { mobileWaitlistAccess } = await import('../../src/lib/commander/publicWaitlistAccess');
    const client = harness.client();
    const from = client.from;
    const room = { id: 12, commander_enabled: true };
    harness.db.tables.commander_venue_settings[0].max_waitlist_size = 2;
    const countedClient = { from: name => {
      const q = from(name);
      const select = q.select.bind(q);
      q.select = (columns, options) => {
        if (options?.head) q.then = (ok, bad) => Promise.resolve({ count, error: null }).then(ok, bad);
        return select(columns, options);
      };
      return q;
    } };
    expect(await mobileWaitlistAccess(countedClient, room, 60, [{ game_type: 'nlh', stakes: '1/2' }]))
      .toMatchObject({ mobile_waitlist_mode: 'view', mobile_waitlist_reason: 'unavailable' });
  });

  it('reads every live public queue and offers the same games to the mobile join guard', async () => {
    const { mobileWaitlistAccess } = await import('../../src/lib/commander/publicWaitlistAccess');
    const venue = harness.db.tables.poker_venues[0];
    venue.commander_enabled = true;
    const createdAt = minutesAgo(10);
    const typical = { ...row('walkin'), created_at: createdAt, stakes: '1/3' };
    harness.db.tables.commander_waitlist = [
      ...Array.from({ length: 200 }, (_, i) => ({
        ...typical, id: `entry-${String(i).padStart(3, '0')}`, position: 201 - i,
      })),
      { ...typical, id: 'entry-tail', game_type: 'PLO', stakes: '2/5', position: 1 },
      { ...typical, id: 'entry-front', position: 1, player_name: 'First InLine' },
      { ...typical, id: 'expired-tail', game_type: 'Mixed', hold_expires_at: minutesAgo(1) },
      { ...typical, id: 'other-room', venue_id: 34, game_type: 'Stud' },
    ];
    const res = await call(venueList, { query: { venueId: '12', mobile_access: '1' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.waitlists).toEqual(expect.arrayContaining([
      expect.objectContaining({ game_type: 'NLH', count: 201, players: expect.arrayContaining([
        expect.objectContaining({ alias: 'First I.', position: 1 }),
      ]) }),
      expect.objectContaining({ game_type: 'PLO', count: 1 }),
    ]));
    expect(res.body.data.mobile_games).toHaveLength(2);
    const postAccess = await mobileWaitlistAccess(harness.client(), venue, 60);
    expect(postAccess.mobile_games).toEqual(expect.arrayContaining(res.body.data.mobile_games.map(({ title, ...game }) => game)));
    expect(res.body.data.mobile_games.every(game => game.title === `${game.game_type} ${game.stakes}`)).toBe(true);
    expect(postAccess.mobile_games).toHaveLength(2);
    expect(waitlistWrites()).toEqual([]);
  });

  it('restricted: an anonymous read writes nothing', async () => {
    const res = await call(venueList, { query: { venueId: '12' } });
    expect(res.statusCode).toBe(200);
    expect(waitlistWrites()).toEqual([]);
    expect(row('overdue').status).toBe('waiting');
  });

  it('restricted: staff of another room read as a stranger and write nothing', async () => {
    const res = await call(venueList, { query: { venueId: '12' }, headers: await staffHeader(BRUSH_B) });
    expect(res.statusCode).toBe(200);
    expect(waitlistWrites()).toEqual([]);
  });

  it('legitimate: the anonymous list still leaves out the overdue hold and keeps the rest', async () => {
    const res = await call(venueList, { query: { venueId: '12' } });
    expect(aliases(res)).toEqual(['Wally W.', 'Fran F.']);
    expect(res.body.data.waitlists[0].count).toBe(2);
    expect(JSON.stringify(res.body)).not.toContain('notes');
    expect(JSON.stringify(res.body)).not.toContain('checked_in_at');
  });

  it('legitimate: the room\'s own staff read still stores the expiry', async () => {
    const res = await call(venueList, { query: { venueId: '12' }, headers: await staffHeader(BRUSH_A) });
    expect(res.statusCode).toBe(200);
    expect(row('overdue').status).toBe('passed');
    expect(aliases(res)).toEqual(['Wally W.', 'Fran F.']);
  });
});

describe('GET /api/waitlist/[id]', () => {
  it('restricted: a stranger with an entry id writes nothing to the room\'s list', async () => {
    const res = await call(entry, { query: { id: 'walkin' } });
    expect(res.statusCode).toBe(200);
    expect(waitlistWrites()).toEqual([]);
    expect(row('overdue').status).toBe('waiting');
  });

  it('legitimate: a stranger still sees an overdue hold as passed', async () => {
    const res = await call(entry, { query: { id: 'overdue' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.status).toBe('passed');
    expect(res.body.data.hold_expired).toBe(true);
    expect(waitlistWrites()).toEqual([]);
  });

  it('legitimate: a stranger sees a live hold with its expiry time', async () => {
    const res = await call(entry, { query: { id: 'fresh' } });
    expect(res.body.data.status).toBe('waiting');
    expect(typeof res.body.data.hold_expires_at).toBe('string');
  });

  it('legitimate: the entry\'s own signed-in holder and the room\'s staff still store the expiry', async () => {
    const own = await call(entry, { query: { id: 'overdue' }, headers: { authorization: 'Bearer token-overdue' } });
    expect(own.body.data.status).toBe('passed');
    expect(row('overdue').status).toBe('passed');
    harness.db.tables.commander_waitlist.find((r) => r.id === 'overdue').status = 'waiting';
    const staff = await call(entry, { query: { id: 'walkin' }, headers: await staffHeader(BRUSH_A) });
    expect(staff.statusCode).toBe(200);
    expect(row('overdue').status).toBe('passed');
  });
});

describe('authoritative seat-call expiry', () => {
  it('hides an overdue call on phone and TV with the desk closed, then only the winning staff reader notifies', async () => {
    const target = row('walkin');
    Object.assign(target, { status: 'called', last_called_at: minutesAgo(11), call_expires_at: minutesAgo(1), player_phone: '+15550001111' });
    const phone = await call(entry, { query: { id: target.id } });
    expect(phone.body.data.status).toBe('passed');
    const tv = await call(venueList, { query: { venueId: '12' } });
    expect(aliases(tv)).not.toContain('Wally W.');
    expect(target.status).toBe('called');
    expect(waitlistWrites()).toHaveLength(0);
    const headers = await staffHeader(BRUSH_A);
    const staffRead = () => call(venueList, { query: { venueId: '12' }, headers });
    const results = await Promise.all([staffRead(), staffRead()]);
    expect(results.map(r => r.statusCode)).toEqual([200, 200]);
    expect(target.status).toBe('passed');
    expect(timeoutSms).toHaveBeenCalledTimes(1);
  });

  it('leaves undated calls for explicit resolution and silently expires dated historic calls', async () => {
    timeoutSms.mockClear();
    Object.assign(row('overdue'), { status: 'called', last_called_at: null, call_expires_at: null, hold_expires_at: null, player_phone: '+15550001112' });
    Object.assign(row('walkin'), { status: 'called', last_called_at: minutesAgo(1450), call_expires_at: minutesAgo(1440), player_phone: '+15550001113' });
    const result = await call(venueList, { query: { venueId: '12' }, headers: await staffHeader(BRUSH_A) });
    expect(result.statusCode).toBe(200);
    expect(row('overdue').status).toBe('called');
    expect(row('walkin').status).toBe('passed');
    expect(timeoutSms).not.toHaveBeenCalled();
  });

  it('scopes the authenticated mobile join cleanup to the joining account', async () => {
    const { expireSeatCalls } = await import('../../src/lib/commander/waitlistTimeout');
    for (const id of ['overdue', 'walkin']) {
      Object.assign(row(id), { status: 'called', call_expires_at: minutesAgo(1) });
    }
    await expireSeatCalls(harness.client(), 12, { playerId: 'user-overdue' });
    expect(row('overdue').status).toBe('passed');
    expect(row('walkin').status).toBe('called');
  });
  it('accepts one desk extension for the observed deadline and refuses a stale replay', async () => {
    const target = row('walkin');
    const original = minutesAgo(-8);
    Object.assign(target, { status: 'called', last_called_at: minutesAgo(2), call_expires_at: original, call_count: 1 });
    const headers = await staffHeader(BRUSH_A);
    const extend = () => call(entry, { method: 'PATCH', query: { id: target.id }, headers,
      body: { action: 'extend_call', expected_call_expires_at: original } });
    const results = await Promise.all([extend(), extend()]);
    expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(Date.parse(target.call_expires_at)).toBe(Date.parse(original) + 5 * 60000);
    expect((await extend()).statusCode).toBe(409);
    const readback = await call(entry, { query: { id: target.id } });
    expect(readback.body.data.call_expires_at).toBe(target.call_expires_at);
  });
});

describe('personal waitlist next steps', () => {
  it('shows the room timezone and exact current call table only to the holder', async () => {
    const { signWaitlistSelfToken } = await import('../../src/lib/commander/auth');
    const { clearVenueTimeZoneCache } = await import('../../src/lib/commander/venueTimeZone');
    clearVenueTimeZoneCache();
    harness.db.tables.poker_venues[0].timezone = 'America/Los_Angeles';
    const target = row('fresh');
    const calledAt = minutesAgo(1);
    Object.assign(target, { status: 'called', last_called_at: calledAt, call_count: 2, call_expires_at: minutesAgo(-3) });
    const audit = { target_id: target.id, venue_id: 12, action_category: 'waitlist', action: 'call', target_type: 'commander_waitlist',
      metadata: { called_at: calledAt, call_count: 2, table_number: 8 } };
    harness.db.tables.commander_audit_logs = [audit];
    const url = { id: target.id };
    const read = async headers => (await call(entry, { query: url, headers })).body.data;
    expect((await read({})).called_table_number).toBeNull();
    const key = { 'x-waitlist-key': signWaitlistSelfToken(target.id) };
    const owned = await read(key);
    expect(owned).toMatchObject({ called_table_number: 8, venue_time_zone: 'America/Los_Angeles', call_expires_at: target.call_expires_at });
    expect(owned).not.toHaveProperty('metadata');
    target.call_count = 3;
    expect((await read(key)).called_table_number).toBeNull();
    target.status = 'seated';
    expect((await read(key)).called_table_number).toBeNull();
    clearVenueTimeZoneCache();
  });

  it('agrees on queue position beyond the row cap with mixed stakes and expired holds', async () => {
    const { default: mine } = await import('../../pages/api/waitlist/my');
    const target = row('fresh');
    Object.assign(target, { id: 'z-target', player_id: 'user-overdue', position: 2000 });
    const otherStakes = Array.from({ length: 1001 }, (_, i) => ({
      ...row('walkin'), id: `other-${String(i).padStart(4, '0')}`, stakes: '2/5', position: i + 3,
    }));
    harness.db.tables.commander_waitlist = [row('overdue'), ...otherStakes, row('walkin'), target];
    row('walkin').stakes = '$1 / $3';
    // Emulate the default PostgREST row cap when the caller supplies no limit.
    const from = harness.db.client.from;
    harness.db.client.from = table => {
      const q = from(table);
      if (table === 'commander_waitlist') q.limit(1000);
      return q;
    };
    const phone = await call(entry, { query: { id: target.id } });
    const account = await call(mine, { headers: { authorization: 'Bearer token-overdue' } });
    expect([phone.body.queue_position, account.body.data.entries[0]?.position]).toEqual([2, 2]);
  });

  it('returns status capabilities only for the authenticated account’s active entries', async () => {
    const { default: mine } = await import('../../pages/api/waitlist/my');
    const { verifyWaitlistSelfToken } = await import('../../src/lib/commander/auth');
    Object.assign(row('fresh'), { player_id: 'user-overdue', poker_venues: { timezone: 'America/Los_Angeles' } });
    const res = await call(mine, { headers: { authorization: 'Bearer token-overdue' } });
    expect(res.statusCode).toBe(200);
    const list = res.body.data.entries;
    expect(list).toHaveLength(1);
    expect(list[0].waitlist_entry.venue_time_zone).toBe('America/Los_Angeles');
    expect(list[0].position).toBe(2);
    expect(verifyWaitlistSelfToken('fresh', list[0].waitlist_entry.status_token)).toBe(true);
    expect(verifyWaitlistSelfToken('walkin', list[0].waitlist_entry.status_token)).toBe(false);
  });
});
