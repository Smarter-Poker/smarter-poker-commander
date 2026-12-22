/**
 * Host-side Home Games audit (2026-12-22). Real handlers, in-memory database.
 * Pre-fix run: CMDH_PRE=<copy of the tree before this change>.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdh, routePath } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: events } = await import(routePath('pages/api/home-games/events/index.js'));
const { default: event } = await import(routePath('pages/api/home-games/events/[id].js'));
const { default: rsvp } = await import(routePath('pages/api/home-games/events/[id]/rsvp.js'));
const { default: escrow } = await import(routePath('pages/api/escrow/index.js'));
const { homeGroupInputError } = await import(routePath('src/lib/commander/homeGameInput.js'));
const { mapHomeGamesDbError } = await import(routePath('src/lib/home-games/homeGamesDbError.js'));

const GROUP = '11111111-1111-4111-8111-111111111111';
const GAME = '22222222-2222-4222-8222-222222222222';
const auth = (who) => ({ authorization: `Bearer tok-${who}` });
const day = (n) => new Date(Date.parse('2026-12-22T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const game = (over) => ({ group_id: GROUP, host_id: 'host', title: 'Game', status: 'scheduled', start_time: '19:00:00', max_players: 9,
  commander_home_groups: { id: GROUP, timezone: 'America/Chicago' }, commander_home_rsvps: [], ...over });

function seed(games) {
  const people = ['host', 'cohost', 'player', 'stranger'];
  return resetCmdh({
    commander_home_groups: [{ id: GROUP, owner_id: 'host', name: 'Friday', is_active: true, timezone: 'America/Chicago' }],
    commander_home_members: [
      { id: 'm1', group_id: GROUP, user_id: 'host', role: 'owner', status: 'approved' },
      { id: 'm2', group_id: GROUP, user_id: 'cohost', role: 'admin', status: 'approved' },
      { id: 'm3', group_id: GROUP, user_id: 'player', role: 'member', status: 'approved' },
    ],
    commander_home_games: games,
    commander_home_rsvps: [], commander_escrow_transactions: [], profiles: [],
  }, Object.fromEntries(people.map((id) => [`tok-${id}`, { id, email: `${id}@example.invalid` }])));
}

// 9:30 PM in Chicago on December 21; already December 22 in UTC.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-22T03:30:00Z')); });
afterEach(() => vi.useRealTimers());

describe('a group that plays several nights can be saved', () => {
  it.each(['monday,wednesday,friday', 'monday,tuesday,wednesday,thursday,friday,saturday,sunday'])('%s', (typical_day) => {
    expect(homeGroupInputError({ name: 'Friday', typical_day })).toBeFalsy();
  });
  it('is still bounded', () => expect(homeGroupInputError({ name: 'Friday', typical_day: 'x'.repeat(61) })).toBeTruthy());
});

describe('a second game on a date says so', () => {
  const unique = (name) => ({ code: '23505', message: `duplicate key value violates unique constraint "${name}"` });
  it('names the date, not the membership', () => {
    const { status, body } = mapHomeGamesDbError(unique('uq_commander_home_games_one_active_per_group_per_date'));
    expect(status).toBe(409);
    expect(body.code).toBe('DATE_CONFLICT');
    expect(body.error).toMatch(/Already Has A Game On That Date/);
  });
  it('keeps the membership wording for membership constraints only', () => {
    expect(mapHomeGamesDbError(unique('commander_home_members_group_id_user_id_key')).body.code).toBe('MEMBERSHIP_CONFLICT');
    expect(mapHomeGamesDbError(unique('commander_home_groups_slug_key')).body.code).toBe('ALREADY_EXISTS');
  });
  it('reaches the host who schedules it', async () => {
    seed([]);
    const from = harness.db.client.from;
    harness.db.client.from = (name) => {
      const b = from(name);
      if (name === 'commander_home_games') {
        const insert = b.insert;
        b.insert = (row) => { insert(row); b.maybeSingle = async () => ({ data: null, error: unique('uq_commander_home_games_one_active_per_group_per_date') }); return b; };
      }
      return b;
    };
    const res = await call(events, { method: 'POST', headers: auth('host'), body: { group_id: GROUP, scheduled_date: day(3), start_time: '19:00' } });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('DATE_CONFLICT');
  });
});

describe('DELETE never touches a finished game', () => {
  it.each(['completed', 'cancelled'])('%s is refused and unchanged', async (status) => {
    seed([game({ id: GAME, status, scheduled_date: day(-7) })]);
    const res = await call(event, { method: 'DELETE', query: { id: GAME }, headers: auth('host') });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('GAME_ALREADY_FINAL');
    expect(harness.db.tables.commander_home_games[0].status).toBe(status);
    expect(harness.db.writes).toEqual([]);
  });
  it('a game that finishes between the read and the write is not cancelled', async () => {
    seed([game({ id: GAME, scheduled_date: day(0) })]);
    const from = harness.db.client.from;
    harness.db.client.from = (name) => {
      const b = from(name);
      const update = b.update;
      b.update = (row) => { harness.db.tables.commander_home_games[0].status = 'completed'; return update(row); };
      return b;
    };
    expect((await call(event, { method: 'DELETE', query: { id: GAME }, headers: auth('host') })).statusCode).toBe(409);
    expect(harness.db.tables.commander_home_games[0].status).toBe('completed');
  });
  it('a scheduled game is still cancelled', async () => {
    seed([game({ id: GAME, scheduled_date: day(3) })]);
    expect((await call(event, { method: 'DELETE', query: { id: GAME }, headers: auth('host') })).statusCode).toBe(200);
    expect(harness.db.tables.commander_home_games[0].status).toBe('cancelled');
  });
});

describe('GET events for one group', () => {
  const list = (query = {}, who = 'player') => call(events, { method: 'GET', query: { group_id: GROUP, ...query }, headers: auth(who) });
  const ids = (res) => res.body.events.map((e) => e.id);
  const finished = Array.from({ length: 60 }, (_, i) => game({ id: `old-${i + 1}`, status: 'completed', scheduled_date: day(-7 * (i + 1)) }));

  it('sixty finished games never hide what is coming, soonest first, then the newest past', async () => {
    seed([...finished, game({ id: 'later', scheduled_date: day(10) }), game({ id: 'sooner', scheduled_date: day(2) }),
      game({ id: 'live', status: 'in_progress', scheduled_date: day(-1) }), game({ id: 'gone', status: 'cancelled', scheduled_date: day(4) })]);
    const all = ids(await list());
    expect(all.slice(0, 5)).toEqual(['live', 'sooner', 'later', 'old-1', 'old-2']);
    expect(all).toHaveLength(3 + 20);
    const five = await list({ limit: '2' });
    expect(ids(five)).toEqual(['live', 'sooner']);
    expect(five.body.total).toBe(23);
    const upcoming = await list({ upcoming: 'true', limit: '1' });
    expect(ids(upcoming)).toEqual(['live']);
    expect(upcoming.body.total).toBe(3);
  });
  it('tonight is upcoming where the game is, though UTC has moved on; an unstarted old game is past', async () => {
    seed([game({ id: 'tonight', scheduled_date: day(-1) }), game({ id: 'missed', scheduled_date: day(-3) }),
      game({ id: 'london', scheduled_date: day(-1), timezone: 'Europe/London' })]);
    expect(ids(await list({ upcoming: 'true' }))).toEqual(['tonight']);
    expect(ids(await list())).toEqual(['tonight', 'london', 'missed']);
  });
  it('carries the caller\'s own whole reply and nobody else\'s', async () => {
    seed([game({ id: 'a', scheduled_date: day(2), commander_home_rsvps: [
      { user_id: 'player', response: 'yes', is_confirmed: true, seat_number: 4, bringing_guests: 2, guest_names: ['Al', 'Bo'], message: 'Late' },
      { user_id: 'cohost', response: 'no', message: 'Private Note' }] }), game({ id: 'b', scheduled_date: day(3) })]);
    const res = await list();
    expect(res.body.events[0].my_rsvp).toEqual({ response: 'yes', is_confirmed: true, seat_number: 4, bringing_guests: 2, guest_names: ['Al', 'Bo'], message: 'Late' });
    expect(res.body.events[1].my_rsvp).toBeNull();
    expect(JSON.stringify(res.body)).not.toContain('Private Note');
  });
  it('is empty for somebody outside the group', async () => {
    seed([game({ id: 'a', scheduled_date: day(2) })]);
    harness.db.tables.commander_home_members.push({ id: 'm9', group_id: 'other', user_id: 'stranger', role: 'owner', status: 'approved' });
    expect((await list({}, 'stranger')).body.events).toEqual([]);
  });
});

describe('POST rsvp keeps what the player did not send', () => {
  const reply = (body) => call(rsvp, { method: 'POST', query: { id: GAME }, headers: auth('player'), body });
  const row = () => harness.db.tables.commander_home_rsvps[0];
  const start = (over = {}) => {
    seed([game({ id: GAME, scheduled_date: day(3), allow_guests: true, guest_limit: 3, ...over })]);
    harness.db.tables.commander_home_rsvps.push({ id: '33333333-3333-4333-8333-333333333331', game_id: GAME, user_id: 'player', response: 'maybe',
      is_confirmed: false, bringing_guests: 2, guest_names: ['Al', 'Bo'], message: 'Running Late' });
  };
  it('a one-tap answer keeps guests, names and note', async () => {
    start();
    expect((await reply({ response: 'yes' })).statusCode).toBe(200);
    expect(row()).toMatchObject({ response: 'yes', bringing_guests: 2, guest_names: ['Al', 'Bo'], message: 'Running Late' });
  });
  it('zero and empty are answers', async () => {
    start();
    await reply({ response: 'yes', bringing_guests: 0, guest_names: [], message: '' });
    expect(row()).toMatchObject({ bringing_guests: 0, guest_names: [], message: null });
  });
  it('kept guests still follow the host rule in force now', async () => {
    start({ allow_guests: false });
    expect((await reply({ response: 'yes' })).statusCode).toBe(200);
    expect(row()).toMatchObject({ bringing_guests: 0, guest_names: [] });
  });
});

describe('GET escrow for a group', () => {
  const read = (who, query = { group_id: GROUP }) => call(escrow, { method: 'GET', query, headers: auth(who) });
  beforeEach(() => {
    seed([game({ id: GAME, scheduled_date: day(2) }), game({ id: 'g2', host_id: 'cohost', scheduled_date: day(3) }), game({ id: 'gx', group_id: 'other', scheduled_date: day(3) })]);
    const from = harness.db.client.from;
    harness.db.client.from = (name) => { const b = from(name); b.range = () => b; return b; };
    const base = { player_id: 'player', status: 'held', payment_reference: 'REF', notes: 'note', created_at: '2026-12-10' };
    harness.db.tables.commander_escrow_transactions.push({ ...base, id: 'e1', home_game_id: GAME, amount: 100 }, { ...base, id: 'e2', home_game_id: 'g2', amount: 50 },
      { ...base, id: 'e3', home_game_id: GAME, amount: 20, status: 'released' }, { ...base, id: 'ex', home_game_id: 'gx', amount: 9 });
    harness.db.tables.profiles.push({ id: 'player', display_name: 'Pat' });
  });
  it('gives the owner every game of the group and no other group', async () => {
    const res = await read('host');
    expect(res.statusCode).toBe(200);
    const rows = Object.fromEntries(res.body.data.transactions.map((t) => [t.id, t]));
    expect(Object.keys(rows).sort()).toEqual(['e1', 'e2', 'e3']);
    expect(rows.e1).toMatchObject({ can_refund: true, player_name: 'Pat', payment_reference: 'REF' });
    expect(rows.e3.can_refund).toBe(false);
    // Another member hosts g2: its amount is shown, its payment details are not, and only that host may refund it.
    expect(rows.e2).toMatchObject({ amount: 50, can_refund: false });
    expect(rows.e2.payment_reference).toBeUndefined();
  });
  it('admits an approved co-host and refuses a player, a removed co-host and a stranger', async () => {
    expect((await read('cohost')).statusCode).toBe(200);
    expect((await read('player')).statusCode).toBe(403);
    expect((await read('stranger')).statusCode).toBe(403);
    harness.db.tables.commander_home_members[1].status = 'removed';
    expect((await read('cohost')).statusCode).toBe(403);
  });
  it('still asks for one of the two ids', async () => expect((await read('host', {})).statusCode).toBe(400));
});
