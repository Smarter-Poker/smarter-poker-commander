/**
 * Room visits (2026-12-23): a checkout completes, never leaves a seat clock
 * charging behind it, happens once, and a visit left open on an earlier day
 * does not swallow today's. Real handlers, real auth.js, in-memory database;
 * the database half is scripts/ci/test-commander-visits.sh on PostgreSQL.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/errorMonitoring', () => ({ captureException: vi.fn() }));

const { default: checkout } = await import('../../pages/api/sessions/[id]/checkout.js');
const { default: patchSession } = await import('../../pages/api/sessions/[id].js');
const { default: checkIn } = await import('../../pages/api/sessions/index.js');
const { ensureActivePlayerSession, closeFinishedVisits } = await import('../../src/lib/commander/resolveMemberUserId');
const { visitsWithoutSeatClock } = await import('../../src/lib/commander/visitsWithoutSeatClock');

const PLAYER = '10000000-0000-4000-8000-000000000001';
const MANAGER = staffRow('manager-a', 12, 'manager');
const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const visits = () => harness.db.tables.commander_player_sessions;
let rpcCalls;

function seed({ checkInAt = hoursAgo(1), clock = null } = {}) {
  harness.reset({
    commander_staff: [MANAGER],
    commander_player_sessions: [{ id: 'visit-1', venue_id: 12, player_id: PLAYER, status: 'active', check_in_at: checkInAt, check_out_at: null, games_played: 1, metadata: {} }],
    commander_members: [{ id: 'card-1', venue_id: 12, user_id: PLAYER }],
    commander_table_sessions: clock ? [{ id: 'clock-1', venue_id: 12, member_id: 'card-1', status: clock }] : [],
    commander_games: [], commander_seats: [], commander_tables: [], commander_table_seats: [],
    commander_venue_settings: [{ venue_id: 12 }], poker_venues: [{ id: 12, timezone: 'America/Chicago' }],
  });
  rpcCalls = [];
  harness.db.client.rpc = async (name, args) => {
    rpcCalls.push({ name, args });
    if (name === 'commander_close_finished_visit') {
      const row = visits().find((v) => v.player_id === args.p_player && !v.check_out_at);
      if (!row || harness.stillHere) return { data: null, error: null };
      Object.assign(row, { status: 'completed', check_out_at: hoursAgo(20) });
      return { data: row.id, error: null };
    }
    return { data: 3, error: null };
  };
  harness.stillHere = false;
}
beforeEach(() => seed());
const asManager = async (route, method, body = {}, query = { id: 'visit-1' }) =>
  call(route, { method, query, body, headers: await staffHeader(MANAGER) });

describe('checking a player out', () => {
  it('completes the visit', async () => {
    const res = await asManager(checkout, 'POST');
    expect(res.statusCode).toBe(200);
    expect(visits()[0].status).toBe('completed');
  });

  it.each(['active', 'paused', 'meal_break'])('is refused while the seat clock is %s, and changes nothing', async (clock) => {
    for (const run of [() => asManager(checkout, 'POST'), () => asManager(patchSession, 'PATCH', { action: 'checkout' }), () => asManager(patchSession, 'PATCH', { action: 'abandon' })]) {
      seed({ clock });
      const res = await run();
      expect(res.statusCode).toBe(409);
      expect(res.body.error.code).toBe('SEAT_TIME_RUNNING');
      expect(visits()[0].check_out_at).toBeNull();
    }
  });

  it('happens once: a finished visit is not closed or abandoned again', async () => {
    await asManager(checkout, 'POST');
    const first = visits()[0].check_out_at;
    expect((await asManager(checkout, 'POST')).statusCode).toBe(400);
    expect((await asManager(patchSession, 'PATCH', { action: 'abandon' })).statusCode).toBe(400);
    expect(visits()[0]).toMatchObject({ status: 'completed', check_out_at: first });
  });
});

describe('a visit left open on an earlier day', () => {
  it('is closed by the next seat, which starts its own visit', async () => {
    seed({ checkInAt: hoursAgo(50) });
    const out = await ensureActivePlayerSession(harness.client(), { venueId: 12, playerId: PLAYER, incrementGames: true });
    expect(out).toMatchObject({ ok: true, created: true });
    expect(rpcCalls[0]).toMatchObject({ name: 'commander_close_finished_visit', args: { p_venue: 12, p_player: PLAYER, p_reason: 'next_visit' } });
    expect(visits()).toHaveLength(2);
  });

  it('stays the same visit when the database says the player never left', async () => {
    seed({ checkInAt: hoursAgo(50) });
    harness.stillHere = true;
    const out = await ensureActivePlayerSession(harness.client(), { venueId: 12, playerId: PLAYER, incrementGames: true });
    expect(out).toMatchObject({ created: false, sessionId: 'visit-1' });
    expect(visits()[0].games_played).toBe(2);
  });

  it('does not refuse the next check-in; one from today still does', async () => {
    seed({ checkInAt: hoursAgo(50) });
    expect((await asManager(checkIn, 'POST', { venue_id: 12, player_id: PLAYER })).statusCode).toBe(201);
    seed({ checkInAt: new Date().toISOString() });
    expect((await asManager(checkIn, 'POST', { venue_id: 12, player_id: PLAYER })).statusCode).toBe(400);
    expect(rpcCalls).toHaveLength(0);
  });
});

it('closing the day closes the visits, and a failure there never blocks the close', async () => {
  expect(await closeFinishedVisits(harness.client(), 12)).toBe(3);
  harness.db.client.rpc = async () => ({ data: null, error: { message: 'boom' } });
  expect(await closeFinishedVisits(harness.client(), 12)).toBe(0);
});

it('a linked player\'s visit is not added to their own seat clock', async () => {
  const rows = [{ id: 'v1', player_id: PLAYER }, { id: 'v2', player_id: 'app-only' }, { id: 'v3', player_id: null }];
  const left = await visitsWithoutSeatClock(harness.client(), 12, rows, [{ member_id: 'card-1' }]);
  expect(left.map((v) => v.id)).toEqual(['v2', 'v3']);
  expect(await visitsWithoutSeatClock(harness.client(), 12, rows, [])).toHaveLength(3);
});
