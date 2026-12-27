/**
 * Who Has Seen The Address (2026-12-18). Hosts read hg_address_views, but the
 * Commander routes sent a game's address without recording it. Each route now
 * records the account that was sent the address, and only then.
 * Real handlers, real auth.js, real messenger, in-memory database.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdh } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn(async () => ({})) }));

import { carriesHomeGameLocation, noteHomeGameAddressViews, NOTE_TIMEOUT_MS } from '../../src/lib/commander/homeGameAddressViews';
const { default: eventList } = await import('../../pages/api/home-games/events/index.js');
const { default: eventDetail } = await import('../../pages/api/home-games/events/[id].js');
const { default: approveRsvp } = await import('../../pages/api/home-games/approve-rsvp.js');
const { default: rsvpRoute } = await import('../../pages/api/home-games/rsvps/[id].js');

const GROUP = '11111111-1111-4111-8111-111111111111';
const GAME = '22222222-2222-4222-8222-222222222222';
const OPEN_GAME = '22222222-2222-4222-8222-222222222223';
const R = (n) => `33333333-3333-4333-8333-33333333333${n}`;
const ADDRESS = '4417 Private Lane';
const GATE = 'Gate code 7731';

const game = (id, address_visible_to) => ({
  id, group_id: GROUP, host_id: 'host', title: 'Friday', status: 'scheduled', scheduled_date: '2099-01-10', start_time: '19:00',
  max_players: 9, address: ADDRESS, location_notes: GATE, notes_for_attendees: 'Rear gate', address_visible_to,
  approximate_lat: 41.7112, approximate_lng: -87.7498,
  commander_home_groups: { id: GROUP, name: 'Friday Game', owner_id: 'host', timezone: 'America/Chicago', state: 'IL' },
  profiles: { id: 'host', display_name: 'Host', avatar_url: null },
  commander_home_rsvps: [
    { id: R(1), user_id: 'guest', response: 'yes', is_confirmed: true },
    { id: R(2), user_id: 'pending', response: 'yes', is_confirmed: false },
  ],
});
const views = () => harness.db.rpcCalls.filter((c) => c.fn === 'hg_note_address_view').map((c) => c.args);
const view = (p_viewer, p_source, p_game = GAME) => ({ p_game, p_viewer, p_source });
const as = (user) => ({ authorization: `Bearer tok-${user}` });
const detail = (user, opts = {}) => call(eventDetail, { method: 'GET', query: { id: GAME }, headers: as(user), ...opts });
const list = (user) => call(eventList, { method: 'GET', query: {}, headers: as(user) });
const rsvp = (user, n, opts = {}) => call(rsvpRoute, { method: 'GET', query: { id: R(n) }, headers: as(user), ...opts });

let errorLog;
beforeEach(() => {
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const users = ['host', 'guest', 'pending', 'admin', 'outsider'];
  resetCmdh({
    commander_home_groups: [{ id: GROUP, owner_id: 'host', name: 'Friday Game', is_active: true }],
    commander_home_games: [game(GAME, 'approved')],
    commander_home_rsvps: [
      { id: R(1), game_id: GAME, user_id: 'guest', response: 'yes', is_confirmed: true, bringing_guests: 0 },
      { id: R(2), game_id: GAME, user_id: 'pending', response: 'yes', is_confirmed: false, bringing_guests: 0 },
    ],
    commander_home_members: [
      { id: 'm-host', group_id: GROUP, user_id: 'host', role: 'owner', status: 'approved' },
      { id: 'm-admin', group_id: GROUP, user_id: 'admin', role: 'admin', status: 'approved' },
      { id: 'm-guest', group_id: GROUP, user_id: 'guest', role: 'member', status: 'approved' },
      { id: 'm-pending', group_id: GROUP, user_id: 'pending', role: 'member', status: 'approved' },
    ],
  }, Object.fromEntries(users.map((u) => [`tok-${u}`, { id: u, email: `${u}@example.invalid` }])));
});
afterEach(() => { vi.useRealTimers(); errorLog.mockRestore(); });

describe('GET events/[id]', () => {
  it('a confirmed guest gets no address and no view record', async () => {
    const res = await detail('guest');
    expect(res.body.event.address).toBeNull();
    expect(res.body.event).toMatchObject({ approximate_lat: 41.71, approximate_lng: -87.75 });
    expect(views()).toEqual([]);
  });
  it('a member the address is hidden from is not recorded', async () => {
    const res = await detail('pending');
    expect(res.body.event.address).toBeNull();
    expect(views()).toEqual([]);
  });
  it('the host is recorded, as the planner records staff', async () => {
    await detail('host');
    expect(views()).toEqual([view('host', 'event')]);
  });
  it('a non-host admin gets no gate notes on the reader route', async () => {
    const res = await detail('admin');
    expect(res.body.event.address).toBeNull();
    expect(res.body.event.location_notes).toBeNull();
    expect(views()).toEqual([]);
  });
  it('a refused reader and one with no session are not recorded', async () => {
    expect((await detail('outsider')).statusCode).toBe(403);
    expect((await detail('guest', { headers: {} })).statusCode).toBe(401);
    expect(views()).toEqual([]);
  });
});

describe('events list and host writes', () => {
  it('the list records only the games whose location it carries', async () => {
    harness.db.tables.commander_home_games.push(game(OPEN_GAME, 'all'));
    const res = await list('pending');
    expect(res.body.events).toHaveLength(2);
    for (const event of res.body.events) expect(event).toMatchObject({ approximate_lat: 41.71, approximate_lng: -87.75 });
    expect(views()).toEqual([]);
  });
  it.each([
    ['start', { action: 'start' }], ['complete', { action: 'complete' }], ['edit', { title: 'New Title' }],
  ])('the host sees their own address after %s and is recorded', async (_name, body) => {
    const res = await detail('host', { method: 'PUT', body });
    expect(res.statusCode).toBe(200);
    expect(res.body.event.address).toBe(ADDRESS);
    expect(views()).toEqual([view('host', 'event')]);
  });
  it.each([
    ['start', { action: 'start' }], ['complete', { action: 'complete' }], ['edit', { title: 'New Title' }],
  ])('a non-host admin receives only the general area after %s', async (_name, body) => {
    const res = await detail('admin', { method: 'PUT', body });
    expect(res.statusCode).toBe(200);
    expect(res.body.event).toMatchObject({
      address: null, location_notes: null, notes_for_attendees: null,
      approximate_lat: 41.71, approximate_lng: -87.75,
    });
    expect(views()).toEqual([]);
    expect((await detail('host')).body.event).toMatchObject({
      address: ADDRESS, location_notes: GATE, approximate_lat: 41.7112, approximate_lng: -87.7498,
    });
  });
  it('creating a game records its host only when it has a location', async () => {
    const create = (extra) => call(eventList, { method: 'POST', headers: as('host'), body: { group_id: GROUP, scheduled_date: '2099-02-01', start_time: '19:00', ...extra } });
    expect((await create({})).statusCode).toBe(201);
    expect(views()).toEqual([]);
    const res = await create({ address: ADDRESS });
    expect(res.statusCode).toBe(201);
    expect(views()).toEqual([view('host', 'event', res.body.event.id)]);
  });
});

describe('approve-rsvp', () => {
  const decide = (action) => call(approveRsvp, { method: 'POST', headers: as('admin'), body: { rsvp_id: R(2), action } });
  it('approval carries no guest address', async () => {
    const res = await decide('approve');
    expect(res.body.data.guest_game_view.address).toBeNull();
    expect(views()).toEqual([]);
  });
  it('a decline carries no address and records nobody', async () => {
    const res = await decide('decline');
    expect(res.body.data.guest_game_view.address).toBeNull();
    expect(views()).toEqual([]);
  });
});

describe('rsvps/[id]', () => {
  it('neither confirmed nor unconfirmed guests receive the address', async () => {
    expect((await rsvp('guest', 1)).body.data.event.address).toBeNull();
    expect((await rsvp('pending', 2)).body.data.event.address).toBeNull();
    expect(views()).toEqual([]);
  });
  const approve = () => rsvp('host', 2, { method: 'PATCH', body: { action: 'approve' } });
  it('approval asks for direct contact and never sends the address', async () => {
    expect((await approve()).body.data.state_changed).toBe(true);
    expect(harness.db.tables.social_messages[0].content).not.toContain(ADDRESS);
    expect(harness.db.tables.social_messages[0].content).toContain('contact me directly');
    expect(views()).toEqual([]);
  });
  it('a message that was not delivered, or has no address in it, records nobody', async () => {
    harness.db.failTables.social_messages = true;
    expect((await approve()).statusCode).toBe(200);
    expect(views()).toEqual([]);
    harness.db.failTables = {};
    harness.db.tables.notifications = [];
    Object.assign(harness.db.tables.commander_home_rsvps[1], { is_confirmed: false });
    harness.db.tables.commander_home_games[0].address = null;
    await approve();
    expect(harness.db.tables.social_messages[0].content).toContain('contact me directly');
    expect(views()).toEqual([]);
  });
});

describe('a record that fails', () => {
  const failures = {
    refuses: () => ({ data: null, error: { code: '42501', message: 'permission denied' } }),
    throws: () => { throw new Error('fetch failed'); },
  };
  it.each(Object.keys(failures))('leaves every response unchanged when the RPC %s, and is logged without the address', async (kind) => {
    const run = async () => [await detail('host'), await list('host'), await rsvp('host', 1)].map((r) => [r.statusCode, r.body]);
    const healthy = await run();
    harness.db.rpcHandlers.hg_note_address_view = failures[kind];
    errorLog.mockClear();
    expect(await run()).toEqual(healthy);
    const lines = errorLog.mock.calls.filter((c) => String(c[0]).includes('address-views'));
    expect(lines).toHaveLength(3);
    expect(JSON.stringify(lines)).not.toMatch(/Private Lane|7731/);
  });
  it('a database that never answers holds the request no longer than the limit', async () => {
    vi.useFakeTimers();
    const done = vi.fn();
    const pending = noteHomeGameAddressViews({ rpc: () => new Promise(() => {}) }, { viewerId: 'guest', games: game(GAME), source: 'route' }).then(done);
    await vi.advanceTimersByTimeAsync(NOTE_TIMEOUT_MS - 1);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('address-views'), 'route', GAME, 'TIMEOUT');
  });
});

describe('the helper', () => {
  it('skips a reader with no account, no game, and blank fields; one call per game', async () => {
    const rpc = vi.fn(async () => ({ error: null }));
    await noteHomeGameAddressViews({ rpc }, { viewerId: null, games: game(GAME), source: 'route' });
    await noteHomeGameAddressViews({ rpc }, { viewerId: 'guest', games: null, source: 'route' });
    await noteHomeGameAddressViews({ rpc }, { viewerId: 'guest', games: [], source: 'route' });
    expect(rpc).not.toHaveBeenCalled();
    await noteHomeGameAddressViews({ rpc }, { viewerId: 'guest', games: [game(GAME), game(GAME)], source: 'calendar' });
    expect(rpc.mock.calls).toEqual([['hg_note_address_view', view('guest', 'calendar')]]);
    expect(carriesHomeGameLocation({ id: GAME, address: '  ', location_notes: '', notes_for_attendees: null })).toBe(false);
    expect(carriesHomeGameLocation({ id: GAME, notes_for_attendees: 'Park behind' })).toBe(true);
  });
});
