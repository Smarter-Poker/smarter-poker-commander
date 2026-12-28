import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdh } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: detail } = await import('../../pages/api/home-games/groups/[id]');
const { default: groups } = await import('../../pages/api/home-games/groups/index');
const { default: events } = await import('../../pages/api/home-games/events/index');
const { default: event } = await import('../../pages/api/home-games/events/[id]');
const { default: decide } = await import('../../pages/api/home-games/approve-rsvp');
const { default: review } = await import('../../pages/api/home-games/rsvps/[id]');
const { default: replies } = await import('../../pages/api/home-games/events/[id]/rsvp');
const { default: series } = await import('../../pages/api/home-games/recurring');
const { previewSeries } = await import('../../src/lib/home-games/series');

const id = '11111111-1111-4111-8111-111111111111';
const game = '22222222-2222-4222-8222-222222222222';
const reply = '33333333-3333-4333-8333-333333333333';
const rev = '2026-12-01T00:00:00Z';
const headers = { authorization: 'Bearer owner' };
const save = body => call(detail, { method: 'PATCH', query: { id }, headers, body });
const schedule = extra => call(events, { method: 'POST', headers, body: {
  group_id: id, scheduled_date: '2027-01-08', start_time: '19:00', ...extra,
} });
const changeGame = body => call(event, { method: 'PUT', query: { id: game }, headers, body });
let group, night;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-31T02:00:00Z'));
  const db = resetCmdh({
    commander_home_groups: [{ id, owner_id: 'host', name: 'Friday', is_active: true, is_private: false,
      timezone: 'America/Los_Angeles', typical_buyin_max: 150, updated_at: rev }],
    commander_home_members: [
      { id: '1', user_id: 'host', group_id: id, status: 'approved', role: 'owner' },
      { id: '2', user_id: 'player', group_id: id, status: 'approved', role: 'member' },
    ],
    commander_home_games: [{ id: game, group_id: id, host_id: 'host', status: 'scheduled', max_players: 6,
      min_players: 3, scheduled_date: '2027-01-02', start_time: '19:00', updated_at: rev }],
    commander_home_rsvps: [{ id: reply, game_id: game, user_id: 'player', response: 'yes', is_confirmed: false,
      bringing_guests: 0, updated_at: rev }],
    social_pages: [], profiles: [],
  }, { owner: { id: 'host', email: 'host@example.invalid' }, member: { id: 'player', email: 'player@example.invalid' } });
  group = db.tables.commander_home_groups[0];
  night = db.tables.commander_home_games[0];
});
afterEach(() => vi.useRealTimers());

describe('group settings have one authority', () => {
  it('restricts audit history by group, target, action, viewer, fields and length', async () => {
    const sensitive = 'not-for-members';
    const row = { group_id: id, target_id: id, target_type: 'group', action: 'group.settings_changed',
      actor_id: sensitive, metadata: { fields: ['is_private', 'contact_phone', 'address', 'max_players', 'requires_approval'],
        before: { is_private: false, contact_phone: sensitive }, after: { max_players: 8, requires_approval: sensitive, address: sensitive } } };
    harness.db.tables.commander_home_audit_log = [
      ...Array.from({ length: 11 }, (_, i) => ({ ...row, created_at: new Date(1600000000000 + i * 1000).toISOString() })),
      ...[{ group_id: game }, { target_id: game }, { target_type: 'player' }, { action: 'other' }]
        .map(extra => ({ ...row, created_at: rev, ...extra })),
    ];
    const get = authorization => call(detail, { method: 'GET', headers: { authorization }, query: { id } });
    const history = (await get('Bearer owner')).body.settings_history;
    expect(history).toHaveLength(10);
    expect(history[0]).toMatchObject({ actor: 'Unknown', before: { is_private: false }, after: { max_players: 8 },
      fields: ['is_private', 'contact_phone', 'max_players', 'requires_approval'], created_at: new Date(1600000010000).toISOString() });
    expect(JSON.stringify(history)).not.toContain(sensitive);
    expect((await get('Bearer member')).body).not.toHaveProperty('settings_history');
    harness.db.failTables.commander_home_audit_log = true;
    expect((await get('Bearer owner')).body.settings_history).toBeNull();
  });
  it('rejects a superseded browser revision and only changes requested fields', async () => {
    const first = await save({ expected_updated_at: rev, stakes: '1/3', timezone: 'America/New_York' });
    expect(first.statusCode).toBe(200);
    expect(first.body.group).toMatchObject({ timezone: 'America/New_York', default_stakes: '1/3' });
    const stale = await save({ expected_updated_at: rev, name: 'Stale' });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.code).toBe('STALE_GROUP');
    const next = await save({ expected_updated_at: first.body.group.updated_at, name: 'New' });
    expect(next.body.group.updated_at).not.toBe(first.body.group.updated_at);
    expect(next.body.group.name).toBe('New');
  });
  it('checks the revision again inside the update, even for an older client', async () => {
    const from = harness.db.client.from;
    harness.db.client.from = table => {
      const q = from(table);
      const update = q.update;
      q.update = row => { group.updated_at = '2026-12-02T00:00:00Z'; return update(row); };
      return q;
    };
    expect((await save({ name: 'Race' })).statusCode).toBe(409);
    expect(group.name).toBe('Friday');
  });
  it.each([
    { city: '123 Main' }, { description: 'Meet at 123 Main St.' }, { website_url: 'https://maps.google.com/123' },
    { is_private: null }, { requires_approval: 'false' }, { visibility: 'public', is_private: true },
    { stakes: '1/2', default_stakes: '5/10' }, { typical_buyin_min: 151 }, { latitude: 41 },
    { timezone: 'Unknown/Zone' }, { website_url: 'javascript:void(0)' }, { quality_score: 99 },
    { auto_generate_games: true }, { frequency: 'weekly', typical_day: 'funday', typical_time: '19:00' },
  ])('rejects conflicting or unsupported inputs %j before a write', async body => {
    expect((await save(body)).statusCode).toBe(400);
    expect(harness.db.writes).toHaveLength(0);
  });
  it('defaults a new group to its state zone', async () => {
    const res = await call(groups, { method: 'POST', headers, body: {
      name: 'Sunday', state: 'CA', profile_photo_url: 'https://example.invalid/photo.jpg',
    } });
    expect(res.body.group?.timezone).toBe('America/Los_Angeles');
  });
  it('never performs an independent, delayed social write', async () => {
    const res = await save({ visibility: 'private' });
    expect(res.body).toMatchObject({ success: true, social_page_synced: true, group: { is_private: true } });
    expect(harness.db.writes).toHaveLength(1);
  });
  it('suppresses archived groups and indeterminate privacy from public detail', async () => {
    group.is_active = false;
    expect((await call(detail, { method: 'GET', query: { id } })).statusCode).toBe(404);
    expect((await call(detail, { method: 'GET', headers: { authorization: 'Bearer member' }, query: { id, include_archived: '1' } })).statusCode).toBe(404);
    const ownerArchived = await call(detail, { method: 'GET', headers, query: { id, include_archived: '1' } });
    expect(ownerArchived.statusCode).toBe(200);
    expect(ownerArchived.body.group.is_active).toBe(false);
    group.is_active = true; group.is_private = null;
    expect((await call(detail, { method: 'GET', query: { id } })).statusCode).toBe(403);
  });
  it('attributes approved co-hosts in history, prevents co-host visibility changes, and patches via hg_apply_group_patch', async () => {
    harness.db.users.cohost = { id: 'cohost-1', email: 'cohost@example.invalid' };
    harness.db.tables.commander_home_members.push({
      id: '3', user_id: 'cohost-1', group_id: id, status: 'approved', role: 'admin',
    });
    harness.db.tables.commander_home_audit_log = [
      { group_id: id, target_id: id, target_type: 'group', action: 'group.settings_changed',
        actor_id: 'cohost-1', created_at: rev, metadata: { fields: ['max_players'], before: { max_players: 6 }, after: { max_players: 8 } } },
      { group_id: id, target_id: id, target_type: 'group', action: 'group.settings_changed',
        actor_id: 'host', created_at: rev, metadata: { fields: ['is_private'], before: { is_private: true }, after: { is_private: false } } },
    ];
    const read = await call(detail, { method: 'GET', headers, query: { id } });
    expect(read.body.settings_history.map(h => h.actor)).toEqual(['Co-Host', 'Owner']);

    const cohostHeaders = { authorization: 'Bearer cohost' };
    const refused = await call(detail, { method: 'PATCH', query: { id }, headers: cohostHeaders, body: { visibility: 'private' } });
    expect(refused.statusCode).toBe(403);

    const allowed = await call(detail, { method: 'PATCH', query: { id }, headers: cohostHeaders, body: { stakes: '2/5' } });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.body.group.default_stakes).toBe('2/5');
    expect(harness.db.rpcCalls.some(c => c.fn === 'hg_apply_group_patch' && c.args.p_actor === 'cohost-1')).toBe(true);
  });
  it('refuses raw GPS coordinates, geo URIs and OpenStreetMap links in public copy and unlocks address after ownership transfer', async () => {
    for (const description of ['Park near 41.7185, -87.7534', 'Open geo:41.7185,-87.7534', 'https://www.openstreetmap.org/#map=18/41.7185/-87.7534']) {
      expect((await save({ description })).statusCode).toBe(400);
    }
    night.host_id = 'former-owner';
    night.address = '742 Evergreen Terrace';
    night.commander_home_groups = { id, name: 'Friday', owner_id: 'host' };
    const ownerEvent = await call(event, { method: 'GET', headers, query: { id: game } });
    expect(ownerEvent.statusCode).toBe(200);
    expect(ownerEvent.body.event.address).toBe('742 Evergreen Terrace');
    const memberEvent = await call(event, { method: 'GET', headers: { authorization: 'Bearer member' }, query: { id: game } });
    expect(memberEvent.body.event.address).toBeNull();
  });
  it('does not publish a draft or a past game, even with a long history', async () => {
    harness.db.tables.commander_home_games.unshift(...Array.from({ length: 30 }, (_, n) =>
      ({ ...night, id: String(n), scheduled_date: '2026-12-24', status: n === 0 ? 'scheduled' : 'completed' })),
    { ...night, status: 'draft', id: 'draft' });
    const result = await call(detail, { method: 'GET', query: { id } });
    expect(result.body.group.commander_home_games.map(g => g.id)).toEqual([game]);
  });
});

describe('event invariants', () => {
  it('respects a small game and an explicit disabled guest limit in the group timezone', async () => {
    const res = await schedule({ scheduled_date: '2026-12-30', start_time: '7:00 PM', max_players: 2, guest_limit: 0 });
    expect(res.statusCode).toBe(201);
    expect(res.body.event).toMatchObject({ timezone: 'America/Los_Angeles', min_players: 2, guest_limit: 0 });
  });
  it.each([
    { title: 'Friday 412 S Elm Road' }, { special_rules: 'https://maps.app.goo.gl/secret' },
    { scheduled_date: '2026-12-30', start_time: '18:00' }, { scheduled_date: '2027-02-29' },
    { scheduled_date: '2027-03-14', start_time: '02:30' }, { start_time: '24:15' },
    { min_players: 5, max_players: 4 }, { buyin_min: 500, buyin_max: 99 },
    { guest_limit: 11, allow_guests: true }, { guest_limit: 2, max_players: 2, allow_guests: true },
    { rsvp_closes_at: '2027-02-01T16:00:00Z' }, { structure: 'unknown' },
  ])('refuses unplayable schedule %j', async extra => {
    expect((await schedule(extra)).statusCode).toBe(400);
    expect(harness.db.writes).toHaveLength(0);
  });
  it('allows poker stakes and distinguishes a saved game from a saved host reservation', async () => {
    const res = await schedule({ title: 'Sunday $1/$2 Holdem' });
    expect(res.statusCode).toBe(201);
    expect(res.body.host_seat_confirmed).toBe(true);
    expect(harness.db.tables.commander_home_rsvps.find(row => row.game_id === res.body.event.id)?.is_confirmed).toBe(true);
  });
  it('will not orphan assigned seats or guests on a capacity reduction', async () => {
    const player = harness.db.tables.commander_home_rsvps[0];
    player.bringing_guests = 3;
    expect((await changeGame({ max_players: 3 })).statusCode).toBe(409);
    player.bringing_guests = 0;
    player.seat_number = 5;
    expect((await changeGame({ max_players: 4 })).statusCode).toBe(409);
    expect(night.max_players).toBe(6);
  });
  it.each([{ rsvps_closed: true }, { max_players: 2 }])('can withdraw without overbooking or admitting a late party %j', async flags => {
    Object.assign(night, flags);
    const seats = harness.db.tables.commander_home_rsvps;
    seats[0].is_confirmed = true;
    seats.push({ ...seats[0], id: 'next', user_id: 'other', response: 'waitlist', bringing_guests: 2, is_confirmed: false });
    const result = await call(series, { method: 'POST', headers, body: { action: 'cancel_and_promote', game_id: game, rsvp_id: reply } });
    expect(result.statusCode).toBe(200);
    expect(result.body.data.promoted_rsvp).toBeNull();
    expect(seats[0].response).toBe('no');
    expect(seats[1].response).toBe('waitlist');
  });
  it('does not issue another invitation while a numbered seat offer is open', async () => {
    const seats = harness.db.tables.commander_home_rsvps;
    seats[0].is_confirmed = true;
    seats.push({ ...seats[0], id: 'next', user_id: 'other', response: 'waitlist', is_confirmed: false });
    harness.db.tables.hg_seat_queue = [{ id: 'offered', game_id: game, state: 'offered' }];
    const result = await call(series, { method: 'POST', headers, body: { action: 'cancel_and_promote', game_id: game, rsvp_id: reply } });
    expect(result.statusCode).toBe(200);
    expect(result.body.data.promoted_rsvp).toBeNull();
    expect(seats[1].response).toBe('waitlist');
  });
  it('never confirms a withdrawn request from an old seating screen', async () => {
    Object.assign(harness.db.tables.commander_home_rsvps[0], { response: 'no', commander_home_games: night });
    const result = await call(replies, { method: 'PUT', query: { id: game }, headers, body: {
      rsvp_id: reply, action: 'confirm', seat_number: 1,
    } });
    expect(result.statusCode).toBe(409);
    expect(harness.db.writes).toHaveLength(0);
  });
  it('never sends legacy arrival details from the settings document to a member', async () => {
    night.settings = { arrival: 'private gate code' };
    const read = authorization => call(event, { method: 'GET', headers: { authorization }, query: { id: game } });
    expect((await read('Bearer member')).body.event.settings).toEqual({});
    expect((await read('Bearer owner')).body.event.settings).toEqual(night.settings);
  });
  it('does not expose an unpublished game to an ordinary group member', async () => {
    night.status = 'draft';
    const member = { authorization: 'Bearer member' };
    const list = await call(events, { method: 'GET', headers: member, query: { group_id: id } });
    expect(list.body).toMatchObject({ events: [], total: 0 });
    expect((await call(event, { method: 'GET', headers: member, query: { id: game } })).statusCode).toBe(404);
  });
  it('reports a saved game even when the host reservation fails', async () => {
    harness.db.failTables.commander_home_rsvps = true;
    const result = await schedule({ title: 'Friday' });
    expect(result.statusCode).toBe(201);
    expect(result.body.host_seat_confirmed).toBe(false);
    expect(harness.db.tables.commander_home_games).toHaveLength(2);
  });
  it('persists the validated closing time', async () => {
    const rsvp_closes_at = '2027-01-01T20:00:00Z';
    expect((await schedule({ rsvp_closes_at })).body.event.rsvp_closes_at).toBe(rsvp_closes_at);
  });
  it('prevents partial edits creating a contradiction and protects completed events', async () => {
    expect((await changeGame({ max_players: 2 })).statusCode).toBe(400);
    night.status = 'completed';
    expect((await changeGame({ title: 'Changed' })).statusCode).toBe(409);
    expect(harness.db.writes).toHaveLength(0);
  });
  it('matches the database capacity ceiling for recurring games', () => {
    expect(() => previewSeries({ start_date: '2027-02-03', max_players: 101 }, 'America/Chicago')).toThrow();
  });
  it.each([{ rsvps_closed: true }, { status: 'cancelled' }, { rsvp_closes_at: '2026-12-31T02:00:00Z' }])(
    'all manager routes refuse a closed seat %j before writing a membership or RSVP', async flags => {
      Object.assign(night, flags);
      harness.db.tables.commander_home_rsvps[0].commander_home_games = { ...night };
      const responses = [
        await call(decide, { method: 'POST', headers, body: { rsvp_id: reply, action: 'approve' } }),
        await call(review, { method: 'PATCH', query: { id: reply }, headers, body: { action: 'approve' } }),
        await call(replies, { method: 'PUT', query: { id: game }, headers, body: { rsvp_id: reply, action: 'confirm', seat_number: 1 } }),
      ];
      expect(responses.map(r => r.statusCode)).toEqual([409, 409, 409]);
      expect(harness.db.writes).toHaveLength(0);
    });
});
