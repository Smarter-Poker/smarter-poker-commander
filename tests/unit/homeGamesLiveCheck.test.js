/**
 * Home Games live check (scripts/probe-home-games.mjs, 2026-12-17): outcome
 * classification, the safety refusals and the cleanup order, against a fake
 * production that answers the same URLs and RPCs. The real run needs
 * production and the HG_PROBE_* secrets; this proves the decisions it makes.
 */
import { describe, it, expect } from 'vitest';
import {
  runHomeGamesLiveCheck, classifyOutcome, CheckFailure, CLEANUP_ORDER, OUTCOMES, missingSecrets,
  tomorrowInChicago, audienceProblem, boardShowsSeat, LIVE_CHECK_GROUP, LIVE_CHECK_GAME, SEAT,
} from '../../src/lib/probe/homeGamesLiveCheck.mjs';

const HOST = '44444444-4444-4444-8444-444444444441';
const PLAYER = '44444444-4444-4444-8444-444444444442';
const STRANGER = '44444444-4444-4444-8444-444444444449';
const GROUP = '11111111-1111-4111-8111-111111111111';
const OTHER_GROUP = '11111111-1111-4111-8111-111111111119';
const GAME = '22222222-2222-4222-8222-222222222222';
const LEFTOVER = '22222222-2222-4222-8222-222222222229';
const TABLE = '77777777-7777-4777-8777-777777777771';
const RES = '88888888-8888-4888-8888-888888888881';

const ENV = {
  HG_PROBE_HOST_EMAIL: 'host@example.invalid', HG_PROBE_HOST_PASSWORD: 'pw-host',
  HG_PROBE_PLAYER_EMAIL: 'player@example.invalid', HG_PROBE_PLAYER_PASSWORD: 'pw-player',
};

/** A fake production: one group store, the probe's two accounts, configurable faults. */
function fakeProduction(opts = {}) {
  const s = {
    groups: opts.groups ?? [],
    members: opts.members ?? [],
    games: opts.games ?? [],
    tables: [],
    seats: [],
    calls: [],
    termsInstalled: opts.termsInstalled ?? true,
    hostSummaryLags: opts.hostSummaryLags ?? false,
    faults: opts.faults ?? {},
  };
  const json = (status, data) => ({ status, text: async () => (data === undefined ? '' : JSON.stringify(data)) });
  const who = (headers) => ({ 'Bearer tok-host': HOST, 'Bearer tok-player': PLAYER }[headers?.authorization]);
  const summaryEvents = () => s.games.filter((g) => ['scheduled', 'confirmed', 'in_progress'].includes(g.status)).map((g) => ({
    id: g.id, title: g.title, status: g.status,
    locked: s.hostSummaryLags ? 0 : s.seats.filter((x) => x.game === g.id && x.status === 'reserved').length,
  }));
  const board = (viewer) => ({
    events: s.games.filter((g) => g.status !== 'cancelled').map((g) => ({
      id: g.id, nextNumber: s.tables.filter((t) => t.game === g.id).length + 1,
      tables: s.tables.filter((t) => t.game === g.id).map((t) => ({
        id: t.id, status: 'open_for_rsvp',
        seats: s.seats.filter((x) => x.table === t.id && x.status === 'reserved').map((x) => ({ seat: x.seat, status: x.status, mine: x.user === viewer ? x.id : null })),
      })),
    })),
  });
  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    const user = who(init.headers);
    s.calls.push({ method, path: u.pathname + u.search, body, user });
    if (s.faults[`${method} ${u.pathname}`]) return json(...s.faults[`${method} ${u.pathname}`]);
    if (u.pathname === '/auth/v1/token') {
      if (s.faults.signIn) return json(400, { error: 'invalid_grant' });
      const id = body.email.startsWith('host') ? HOST : PLAYER;
      return json(200, { access_token: id === HOST ? 'tok-host' : 'tok-player', user: { id } });
    }
    if (u.pathname.startsWith('/rest/v1/rpc/')) {
      const fn = u.pathname.slice('/rest/v1/rpc/'.length);
      if (s.faults[fn]) return json(...s.faults[fn]);
      if (fn === 'hg_accept_terms') return s.termsInstalled ? json(200, { accepted: true }) : json(404, { code: 'PGRST202', message: 'Could not find the function' });
      if (fn === 'cancel_home_game') {
        const g = s.games.find((x) => x.id === body.p_game_id);
        if (!g || body.p_caller_user_id !== user) return json(400, { message: 'NOT_AUTHORIZED_TO_CANCEL' });
        g.status = 'cancelled';
        return json(200, { success: true });
      }
      if (fn === 'hg_board') return json(200, board(user));
      if (fn === 'hg_lineup_action') {
        if (body.p_action === 'open') { s.tables.push({ id: TABLE, game: body.p_game }); return json(200, { ok: true }); }
        if (body.p_action === 'release') {
          const seat = s.seats.find((x) => x.id === body.p_input.reservation && x.user === user);
          if (!seat || seat.status !== 'reserved') return json(400, { message: 'RESERVATION_INACTIVE' });
          seat.status = 'released';
          return json(200, { ok: true });
        }
        return json(200, { response: body.p_action });
      }
      if (fn === 'rpc_hg_claim_seat') {
        s.seats.push({ id: RES, table: body.p_table_id, game: s.tables.find((t) => t.id === body.p_table_id).game, seat: body.p_seat_number, user, status: 'reserved' });
        return json(200, RES);
      }
      return json(404, { code: 'PGRST202' });
    }
    const path = u.pathname.replace('/api/commander/home-games', '');
    if (path === '/groups' && method === 'GET') return json(200, { groups: s.groups.filter((g) => g.owner_id === user || s.members.some((m) => m.group_id === g.id && m.user_id === user)) });
    if (path === '/groups' && method === 'POST') {
      s.groups.push({ id: GROUP, owner_id: user, name: body.name, is_private: body.is_private, invite_code: 'LIVE2345' });
      s.members.push({ group_id: GROUP, user_id: user, status: 'approved' });
      return json(201, { group: { id: GROUP } });
    }
    let m;
    if ((m = /^\/groups\/([^/]+)$/.exec(path))) return json(200, { group: s.groups.find((g) => g.id === m[1]) });
    if ((m = /^\/groups\/([^/]+)\/members$/.exec(path))) {
      if (method === 'GET') return json(200, { members: s.members.filter((x) => x.group_id === m[1]) });
      if (method === 'DELETE') { s.members = s.members.filter((x) => !(x.group_id === m[1] && x.user_id === user)); return json(200, { success: true }); }
    }
    if (path === '/host-summary') {
      const g = s.groups.find((x) => x.id === u.searchParams.get('group_id'));
      return json(200, { listing: g.is_private ? 'Private' : 'Listed', followers: opts.followers ?? 0, events: summaryEvents() });
    }
    if (path === '/events' && method === 'POST') {
      s.games.push({ id: GAME, group_id: body.group_id, title: body.title, status: 'scheduled', date: body.scheduled_date });
      return json(201, { event: { id: GAME } });
    }
    if ((m = /^\/join\/(.+)$/.exec(path))) {
      s.members.push({ group_id: GROUP, user_id: user, status: 'approved' });
      return json(201, { success: true, status: 'approved', membership: { id: 'm1', status: 'approved' } });
    }
    return json(404, { error: 'unrouted ' + method + ' ' + path });
  }
  return { s, fetchImpl };
}

function clock() {
  let t = 1_800_000_000_000;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}
const run = (prod, env = ENV) => runHomeGamesLiveCheck({ env, fetchImpl: prod.fetchImpl, ...clock() });
const writes = (prod) => prod.s.calls.filter((c) => c.method !== 'GET' && !c.path.startsWith('/auth/') && !/rpc\/hg_board$/.test(c.path));
const rpcNames = (prod) => prod.s.calls.filter((c) => c.path.startsWith('/rest/v1/rpc/')).map((c) => c.path.slice(13) + (c.body?.p_action ? ':' + c.body.p_action : ''));

describe('a clean run', () => {
  it('passes, creates the private group once, and undoes everything in order', async () => {
    const prod = fakeProduction();
    const r = await run(prod);
    expect(r.outcome, r.markdown).toBe('pass');
    expect(r.ok).toBe(true);
    const created = prod.s.calls.find((c) => c.method === 'POST' && c.path === '/api/commander/home-games/groups');
    expect(created.body).toMatchObject({ name: LIVE_CHECK_GROUP, is_private: true, requires_approval: false });
    expect(created.body).not.toHaveProperty('address');
    expect(prod.s.games[0]).toMatchObject({ title: LIVE_CHECK_GAME, status: 'cancelled' });
    expect(prod.s.seats[0]).toMatchObject({ seat: SEAT, status: 'released' });
    expect(prod.s.members.filter((x) => x.user_id === PLAYER)).toEqual([]);
    expect(r.cleanup.map((c) => [c.name, c.result])).toEqual([['release-seat', 'skipped'], ['cancel-game', 'done'], ['leave-group', 'done']]);
    expect(Object.keys(r.timings)).toEqual(expect.arrayContaining(['sign-in', 'player-reserves-seat-5', 'seat-visible-to-host-and-board', 'total']));
  });

  it('accepts the age terms before joining, and reserves Seat 5 after saying yes', async () => {
    const prod = fakeProduction();
    await run(prod);
    const order = prod.s.calls.map((c) => c.path.replace(/\?.*$/, ''));
    expect(order.indexOf('/rest/v1/rpc/hg_accept_terms')).toBeLessThan(order.findIndex((p) => p.startsWith('/api/commander/home-games/join/')));
    const terms = prod.s.calls.find((c) => c.path.endsWith('hg_accept_terms') && c.user === PLAYER);
    expect(terms).toMatchObject({ body: { p_kind: 'player_age', p_version: 1 } });
    expect(rpcNames(prod).indexOf('hg_lineup_action:yes')).toBeLessThan(rpcNames(prod).indexOf('rpc_hg_claim_seat'));
    expect(prod.s.calls.find((c) => c.path.endsWith('rpc_hg_claim_seat')).body).toEqual({ p_table_id: TABLE, p_seat_number: 5, p_is_guest: false });
  });

  it('reuses the existing group by name and owner, and cancels a game a failed run left behind', async () => {
    const prod = fakeProduction({
      groups: [
        { id: OTHER_GROUP, owner_id: HOST, name: 'Thursday Game', is_private: true, invite_code: 'XXXX2345' },
        { id: GROUP, owner_id: HOST, name: LIVE_CHECK_GROUP, is_private: true, invite_code: 'LIVE2345' },
      ],
      members: [{ group_id: GROUP, user_id: HOST, status: 'approved' }, { group_id: OTHER_GROUP, user_id: STRANGER, status: 'approved' }],
      games: [{ id: LEFTOVER, group_id: GROUP, title: LIVE_CHECK_GAME, status: 'scheduled' }],
    });
    const r = await run(prod);
    expect(r.outcome, r.markdown).toBe('pass');
    expect(prod.s.calls.some((c) => c.method === 'POST' && c.path === '/api/commander/home-games/groups')).toBe(false);
    expect(prod.s.games.find((g) => g.id === LEFTOVER).status).toBe('cancelled');
    // Nothing ever names the other group.
    expect(JSON.stringify(prod.s.calls)).not.toContain(OTHER_GROUP);
  });
});

describe('outcomes', () => {
  it('missing secrets: secret-missing, a failing result, and no request at all', async () => {
    for (const drop of ['HG_PROBE_HOST_EMAIL', 'HG_PROBE_PLAYER_PASSWORD']) {
      const prod = fakeProduction();
      const r = await run(prod, { ...ENV, [drop]: ' ' });
      expect(r.outcome).toBe('secret-missing');
      expect(r.ok).toBe(false);
      expect(r.detail).toContain(drop);
      expect(prod.s.calls).toEqual([]);
    }
    expect(missingSecrets({})).toHaveLength(4);
  });

  it('a refused password: sign-in-refused, nothing written, no secret in the report', async () => {
    const prod = fakeProduction({ faults: { signIn: true } });
    const r = await run(prod);
    expect(r.outcome).toBe('sign-in-refused');
    expect(writes(prod)).toEqual([]);
    expect(r.markdown).not.toMatch(/pw-host|pw-player|example\.invalid/);
  });

  it('terms function not installed on first run: terms-unavailable before any group is created', async () => {
    const prod = fakeProduction({ termsInstalled: false });
    const r = await run(prod);
    expect(r.outcome).toBe('terms-unavailable');
    expect(prod.s.calls.find((c) => c.path.endsWith('hg_accept_terms'))).toMatchObject({ user: HOST, body: { p_kind: 'host', p_version: 1 } });
    expect(writes(prod).filter((c) => !c.path.endsWith('hg_accept_terms'))).toEqual([]);
  });

  it('host terms are accepted before the group is created, and not when it is reused', async () => {
    const fresh = fakeProduction();
    await run(fresh);
    const order = fresh.s.calls.map((c) => `${c.method} ${c.path}`);
    expect(order.indexOf('POST /rest/v1/rpc/hg_accept_terms')).toBeLessThan(order.indexOf('POST /api/commander/home-games/groups'));
    const reused = fakeProduction({ groups: [{ id: GROUP, owner_id: HOST, name: LIVE_CHECK_GROUP, is_private: true, invite_code: 'LIVE2345' }], members: [{ group_id: GROUP, user_id: HOST, status: 'approved' }] });
    await run(reused);
    expect(reused.s.calls.filter((c) => c.path.endsWith('hg_accept_terms')).map((c) => c.body.p_kind)).toEqual(['player_age']);
  });

  it('terms function not installed: terms-unavailable, no join, and the game is still cancelled', async () => {
    const prod = fakeProduction({ termsInstalled: false, groups: [{ id: GROUP, owner_id: HOST, name: LIVE_CHECK_GROUP, is_private: true, invite_code: 'LIVE2345' }], members: [{ group_id: GROUP, user_id: HOST, status: 'approved' }] });
    const r = await run(prod);
    expect(r.outcome).toBe('terms-unavailable');
    expect(prod.s.calls.some((c) => c.path.includes('/join/'))).toBe(false);
    expect(prod.s.games[0].status).toBe('cancelled');
    expect(r.cleanup.map((c) => c.result)).toEqual(['skipped', 'done', 'skipped']);
  });

  it('a refused seat: seat-failed, then the game is cancelled and the player leaves', async () => {
    const prod = fakeProduction({ faults: { rpc_hg_claim_seat: [400, { message: 'SEAT_TAKEN' }] } });
    const r = await run(prod);
    expect(r.outcome).toBe('seat-failed');
    expect(r.cleanup.map((c) => [c.name, c.result])).toEqual([['release-seat', 'skipped'], ['cancel-game', 'done'], ['leave-group', 'done']]);
  });

  it('a seat the host summary never shows: seat-failed after 5 seconds, seat released BEFORE the game is cancelled', async () => {
    const prod = fakeProduction({ hostSummaryLags: true });
    const r = await run(prod);
    expect(r.outcome).toBe('seat-failed');
    expect(r.detail).toMatch(/host summary does not show the seat, board shows Seat 5/);
    expect(r.timings['seat-visible-to-host-and-board']).toBeGreaterThanOrEqual(5000);
    expect(r.cleanup.map((c) => [c.name, c.result])).toEqual([['release-seat', 'done'], ['cancel-game', 'done'], ['leave-group', 'done']]);
    const order = rpcNames(prod);
    expect(order.lastIndexOf('hg_lineup_action:release')).toBeLessThan(order.lastIndexOf('cancel_home_game'));
    expect(prod.s.seats[0].status).toBe('released');
  });

  it('a cleanup that fails outranks pass and keeps the earlier failure as its cause', async () => {
    const passThenStuck = fakeProduction({ faults: { cancel_home_game: [500, { message: 'down' }] } });
    const a = await run(passThenStuck);
    expect([a.outcome, a.cause]).toEqual(['cleanup-failed', null]);
    expect(a.cleanup.map((c) => c.result)).toEqual(['skipped', 'failed', 'done']); // later steps still run

    const seatThenStuck = fakeProduction({ faults: { rpc_hg_claim_seat: [400, {}], 'DELETE /api/commander/home-games/groups/11111111-1111-4111-8111-111111111111/members': [500, {}] } });
    const b = await run(seatThenStuck);
    expect([b.outcome, b.cause]).toEqual(['cleanup-failed', 'seat-failed']);
    expect(b.markdown).toContain('Earlier failure: **seat-failed**');
  });
});

describe('it never reaches anybody but the two probe identities', () => {
  it.each([
    ['a stranger is an approved member', { members: [{ group_id: GROUP, user_id: HOST, status: 'approved' }, { group_id: GROUP, user_id: STRANGER, status: 'approved' }] }],
    ['a stranger is pending', { members: [{ group_id: GROUP, user_id: HOST, status: 'approved' }, { group_id: GROUP, user_id: STRANGER, status: 'pending' }] }],
    ['a roster-only name exists', { members: [{ group_id: GROUP, user_id: HOST, status: 'approved' }, { group_id: GROUP, user_id: null, status: 'approved' }] }],
    ['the group has followers', { followers: 2 }],
    ['the group is listed', { groups: [{ id: GROUP, owner_id: HOST, name: LIVE_CHECK_GROUP, is_private: false, invite_code: 'LIVE2345' }] }],
  ])('%s: setup-failed before anything is scheduled', async (_label, extra) => {
    const prod = fakeProduction({
      groups: [{ id: GROUP, owner_id: HOST, name: LIVE_CHECK_GROUP, is_private: true, invite_code: 'LIVE2345' }],
      members: [{ group_id: GROUP, user_id: HOST, status: 'approved' }],
      ...extra,
    });
    const r = await run(prod);
    expect(r.outcome).toBe('setup-failed');
    expect(writes(prod)).toEqual([]);
  });

  it('two groups with the probe name: setup-failed rather than guessing', async () => {
    const twin = (id) => ({ id, owner_id: HOST, name: LIVE_CHECK_GROUP, is_private: true });
    const prod = fakeProduction({ groups: [twin(GROUP), twin(OTHER_GROUP)] });
    expect((await run(prod)).outcome).toBe('setup-failed');
    expect(writes(prod)).toEqual([]);
  });
});

describe('pure helpers', () => {
  it('classifyOutcome', () => {
    expect(classifyOutcome(null)).toEqual({ outcome: 'pass', cause: null });
    expect(classifyOutcome(new CheckFailure('seat-failed', 'x'))).toEqual({ outcome: 'seat-failed', cause: null });
    expect(classifyOutcome(new TypeError('boom'))).toEqual({ outcome: 'setup-failed', cause: null });
    expect(classifyOutcome(new CheckFailure('not-a-word', 'x')).outcome).toBe('setup-failed');
    expect(classifyOutcome(null, ['x'])).toEqual({ outcome: 'cleanup-failed', cause: null });
    expect(classifyOutcome(new CheckFailure('terms-unavailable', 'x'), ['x'])).toEqual({ outcome: 'cleanup-failed', cause: 'terms-unavailable' });
    expect(OUTCOMES).toEqual(['pass', 'secret-missing', 'sign-in-refused', 'terms-unavailable', 'setup-failed', 'seat-failed', 'cleanup-failed']);
    expect(CLEANUP_ORDER).toEqual(['release-seat', 'cancel-game', 'leave-group']);
  });
  it('tomorrowInChicago uses the Chicago calendar, not UTC', () => {
    // 2026-12-18 03:00 UTC is still 2026-12-17 in Chicago, so tomorrow is the 18th.
    expect(tomorrowInChicago(Date.parse('2026-12-18T03:00:00Z'))).toBe('2026-12-18');
    expect(tomorrowInChicago(Date.parse('2026-12-17T18:00:00Z'))).toBe('2026-12-18');
  });
  it('audienceProblem ignores rows that cannot be notified', () => {
    expect(audienceProblem([{ user_id: STRANGER, status: 'removed' }, { user_id: HOST, status: 'approved' }], [HOST, PLAYER], 0)).toBeNull();
  });
  it('boardShowsSeat needs this reservation in this seat of this game', () => {
    const board = { events: [{ id: GAME, tables: [{ seats: [{ seat: 5, status: 'reserved', mine: RES }] }] }] };
    expect(boardShowsSeat(board, GAME, 5, RES)).toBe(true);
    expect(boardShowsSeat(board, GAME, 4, RES)).toBe(false);
    expect(boardShowsSeat(board, GAME, 5, 'other')).toBe(false);
    expect(boardShowsSeat(board, LEFTOVER, 5, RES)).toBe(false);
    expect(boardShowsSeat(null, GAME, 5, RES)).toBe(false);
  });
});

// 2026-12-17: the first live run had no probe secrets and filed an issue saying
// join or Seat 5 "may be broken in production", although nothing in production
// was touched. A run that never reached production must say so in its title.
import { readFileSync } from 'node:fs';
describe('incident title', () => {
  const wf = readFileSync(new URL('../../.github/workflows/home-games-live-check.yml', import.meta.url), 'utf8');
  it('names secret-missing and sign-in-refused as not run, not as production broken', () => {
    expect(wf).toMatch(/notRun = \['secret-missing', 'sign-in-refused'\]\.includes\(outcome\)/);
    expect(wf).toContain('CANNOT RUN (${outcome}) - production was not tested');
    for (const o of ['secret-missing', 'sign-in-refused']) expect(OUTCOMES).toContain(o);
  });
});
