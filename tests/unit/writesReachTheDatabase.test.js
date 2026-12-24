/**
 * The features found on 2026-12-23 that failed on every use, each through its
 * real handler against a database stand-in that refuses what production
 * refuses: unknown columns, missing NOT NULL columns and CHECK values, all from
 * the generated manifests. Every test here fails on the code before that day.
 */
import crypto from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createSchemaAwareSupabaseMock } from '../helpers/schemaAwareSupabaseMock.js';

let db;
let board;
const STAFF_ID = '5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a';
const USER_ID = '6b6b6b6b-6b6b-4b6b-8b6b-6b6b6b6b6b6b';
const LEAGUE_ID = '7c7c7c7c-7c7c-4c7c-8c7c-7c7c7c7c7c7c';
const REQUEST_ID = '8d8d8d8d-8d8d-4d8d-8d8d-8d8d8d8d8d8d';
const staff = { id: STAFF_ID, user_id: USER_ID, venue_id: 12, role: 'owner', display_name: 'Pat Owner', venue_name: 'Midway Card Room' };

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ from: (t) => db.from(t), rpc: (...a) => db.rpc(...a) }) }));
vi.mock('../../src/lib/commander/auth', async (original) => ({
  ...await original(), guardStaff: async () => staff, getUser: async () => ({ id: USER_ID }),
}));
vi.mock('../../src/lib/serverAuth', () => ({ getServerUserWithFallback: async () => ({ user: { id: USER_ID } }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', async (original) => ({ ...await original(), reportApiError: () => {} }));
vi.mock('../../src/lib/commander/leagueBoard', async (original) => ({ ...await original(), loadLeagueBoard: async () => board }));
vi.mock('../../src/lib/commander/venueTimeZone', async (original) => ({
  ...await original(), fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago' }),
}));

const { default: subscribe } = await import('../../pages/api/notifications/subscribe.js');
const { default: testPush } = await import('../../pages/api/notifications/test-push.js');
const { default: breakAlert } = await import('../../pages/api/tournaments/[id]/break-alert.js');
const { default: season } = await import('../../pages/api/leagues/[id]/season.js');
const { default: leagueDetail } = await import('../../pages/api/leagues/[id]/index.js');
const { default: inbound } = await import('../../pages/api/webhooks/twilio/inbound.js');
const { default: smsReply } = await import('../../pages/api/freerolls/sms-reply.js');
const { default: leaderboards } = await import('../../pages/api/tournaments/leaderboards.js');
const { readDbBoardSnapshot, writeDbBoardSnapshot } = await import('../../src/lib/commander/leaguePhase7.js');
const { buildJobHtml, buildThermalReceiptsForJob } = await import('../../src/lib/commander/receiptTemplates.js');

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc';
const subscription = { endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' } };
const useDb = (fixtures = {}) => { db = createSchemaAwareSupabaseMock({ onViolation: 'return-error', fixtures }); };
const written = (table, op = 'insert') => db.recordedCalls.filter((c) => c.table === table && c.op === op).map((c) => c.payload);

async function call(handler, req) {
  const res = { statusCode: 200, headers: {}, body: null, headersSent: false };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.getHeader = (k) => res.headers[k];
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.headersSent = true; return res; };
  res.send = res.json;
  res.end = () => { res.headersSent = true; return res; };
  await handler({ method: 'POST', headers: {}, query: {}, body: {}, socket: {}, ...req }, res);
  return res;
}

beforeEach(() => useDb());

describe('push subscriptions are saved', () => {
  /** A stand-in for an empty table: reads find nothing, an accepted insert answers its row. */
  const saves = (ctx) => ({ data: ctx.op === 'insert' ? { id: 'sub-1', ...ctx.payload } : null, error: null });

  it('a player subscribes, and the same browser always gets the same token', async () => {
    useDb({ commander_push_subscriptions: saves });
    for (const expected of [1, 2]) {
      const res = await call(subscribe, { body: { subscription } });
      expect(res.statusCode).toBe(201);
      expect(written('commander_push_subscriptions')).toHaveLength(expected);
    }
    const [first, second] = written('commander_push_subscriptions').map((row) => row.device_token);
    expect(first).toMatch(/^endpoint:[0-9a-f]{64}$/);
    expect(second).toBe(first);
  });

  it('the staff self-test subscribes', async () => {
    useDb({ commander_push_subscriptions: saves });
    const res = await call(testPush, { body: { action: 'subscribe', venue_id: 12, subscription } });
    expect(res.body).toMatchObject({ success: true, subscribed: true });
    expect(written('commander_push_subscriptions')[0].device_token).toMatch(/^endpoint:/);
  });

  it('turning them off stops this event, and keeps a phone that also gets its owner alerts', async () => {
    const off = async (row) => {
      useDb({ commander_tournaments: { id: 't-1', venue_id: 12, name: 'Nightly', status: 'running' }, commander_push_subscriptions: { id: 'p-1', subscription_data: { keys: {}, tournament_id: 't-1' }, ...row } });
      expect((await call(breakAlert, { query: { id: 't-1' }, body: { subscription, enabled: false } })).statusCode).toBe(200);
      return written('commander_push_subscriptions', 'update')[0];
    };
    expect(await off({ user_id: null })).toMatchObject({ is_active: false, subscription_data: { keys: {} } });
    expect(await off({ user_id: 'u-1' })).not.toHaveProperty('is_active');
  });

  it('a phone on the public clock subscribes to break alerts', async () => {
    useDb({ commander_push_subscriptions: saves, commander_tournaments: { id: 't-1', venue_id: 12, name: 'Nightly', status: 'running' } });
    const res = await call(breakAlert, { query: { id: 't-1' }, body: { subscription } });
    expect(res.statusCode).toBe(200);
    expect(written('commander_push_subscriptions')[0].device_token).toMatch(/^endpoint:/);
  });
});

describe('league season', () => {
  const league = { id: LEAGUE_ID, venue_id: 12, venues: [12], name: 'Winter League', season: '2026', status: 'active', scoring_system: { game_variant: 'PLO' } };
  const request = { id: REQUEST_ID, league_id: LEAGUE_ID, team_name: 'Aces', status: 'pending', target_player_name: 'Sam', request_type: 'add_player' };
  const post = (body) => call(season, { query: { id: LEAGUE_ID }, body });

  it('lists captain roster requests', async () => {
    useDb({ commander_leagues: league, commander_league_roster_requests: [request] });
    const res = await call(season, { method: 'GET', query: { id: LEAGUE_ID, view: 'roster_requests' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.requests).toHaveLength(1);
  });

  it('records who reviewed a request, by staff id', async () => {
    useDb({ commander_leagues: league, commander_league_roster_requests: request });
    const res = await post({ action: 'review_roster_request', request_id: REQUEST_ID, decision: 'rejected' });
    expect(res.statusCode).toBe(200);
    expect(written('commander_league_roster_requests', 'update')[0]).toMatchObject({ status: 'rejected', reviewed_by_staff_id: STAFF_ID });
  });

  const launch = async (extra = {}) => {
    board = {
      summary: {},
      standings: Array.from({ length: 61 }, (_, i) => ({ qualified: true, rank: i + 1, points: 900 - i, player_name: `Player ${i + 1}`, championship_chips: 25000 })),
    };
    useDb({
      commander_leagues: league,
      commander_tournaments: (ctx) => ({ data: { id: 't-9', name: ctx.payload?.name, scheduled_start: ctx.payload?.scheduled_start }, error: null }),
      ...extra,
    });
    return post({ action: 'launch_toc_finale', name: 'TOC Finale' });
  };

  it('launches the TOC finale with an allowed format and keeps the game', async () => {
    const res = await launch();
    expect(res.statusCode).toBe(201);
    expect(written('commander_tournaments')[0]).toMatchObject({ tournament_type: 'freezeout', variant: 'PLO', settings: { game_variant: 'PLO' } });
  });

  it('queues a voucher for every qualifier that the Print Station can print', async () => {
    const res = await launch();
    expect(res.body.data).toMatchObject({ registered_count: 61, print_jobs_queued: 61, print_error: null });
    const [jobs] = written('commander_print_jobs');
    expect(jobs).toHaveLength(61);
    for (const text of [buildJobHtml(jobs[0]), JSON.stringify(buildThermalReceiptsForJob(jobs[0]))]) {
      for (const part of ['TOC Finale Seat Voucher', 'Player 1', 'Winter League', '25,000 Chips']) expect(text).toContain(part);
    }
  });

  it('says so when the vouchers could not be queued', async () => {
    const res = await launch({ commander_print_jobs: () => ({ data: null, error: { message: 'down' } }) });
    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject({ print_jobs_queued: 0, print_error: 'Seat Vouchers Were Not Sent To The Print Station' });
  });
});

describe('text messages', () => {
  process.env.TWILIO_AUTH_TOKEN = 'wire-test-token';
  const text = (handler, path, body, from = '+17135550142') => {
    const params = { From: from, Body: body, MessageSid: 'SM1' };
    const data = `https://commander.example.invalid${path}` + Object.keys(params).sort().map((k) => k + params[k]).join('');
    const signature = crypto.createHmac('sha1', process.env.TWILIO_AUTH_TOKEN).update(data).digest('base64');
    return call(handler, {
      url: path, body: params,
      headers: { host: 'commander.example.invalid', 'x-forwarded-proto': 'https', 'x-twilio-signature': signature, 'content-type': 'application/x-www-form-urlencoded' },
    });
  };
  const join = () => text(inbound, '/api/commander/webhooks/twilio/inbound', 'JOIN 1/3 NLH');
  const waitlist = [
    { id: 'w1', venue_id: 12, game_type: 'nlh', stakes: '$1/$3', position: 4, status: 'waiting', player_phone: '+13125550001' },
    { id: 'w2', venue_id: 12, game_type: 'nlh', stakes: '2/5', position: 9, status: 'waiting', player_phone: '+13125550002' },
  ];
  const room = {
    commander_games: [{ id: 'g1', venue_id: 12, game_type: 'nlh', stakes: '1/3', status: 'running' }],
    commander_venue_settings: { venue_id: 12, max_waitlist_size: null, desk_customization: {} },
    commander_members: [],
    commander_self_exclusions: [],
  };

  it('JOIN adds the player after the last one waiting for that game', async () => {
    useDb({ ...room, commander_waitlist: waitlist });
    const res = await join();
    expect(String(res.body)).toContain('Joined The');
    expect(written('commander_waitlist')).toHaveLength(1);
    expect(written('commander_waitlist')[0]).toMatchObject({ position: 5, stakes: '1/3', signup_method: 'phone' });
  });

  it('JOIN that could not be saved tells the player', async () => {
    useDb({ ...room, commander_waitlist: (ctx) => (ctx.op === 'insert' ? { data: null, error: { message: 'down' } } : { data: waitlist, error: null }) });
    const res = await join();
    expect(res.statusCode).toBe(200);
    expect(String(res.body)).toContain('Could Not Add You');
  });

  const reply = (body) => text(smsReply, '/api/commander/freerolls/sms-reply', body);

  it('STOP is saved with the time, START clears it', async () => {
    useDb({ newsletter_subscribers: (ctx) => ({ data: [{ is_active: ctx.payload.is_active }], error: null }) });
    expect(String((await reply('STOP')).body)).toContain('Opted Out');
    expect(String((await reply('START')).body)).toContain('Re-Subscribed');
    const [stop, start] = written('newsletter_subscribers', 'upsert');
    expect(stop).toMatchObject({ email: 'sms:+17135550142', is_active: false, unsubscribed_at: expect.any(String) });
    expect(start).toMatchObject({ is_active: true, unsubscribed_at: null });
  });

  it('STOP that could not be saved is never confirmed', async () => {
    useDb({ newsletter_subscribers: () => ({ data: null, error: { message: 'down' } }) });
    const res = await reply('STOP');
    expect(res.statusCode).toBe(200);
    expect(String(res.body)).toContain('Could Not Save Your Opt Out');
    expect(String(res.body)).not.toContain('Have Been Opted Out');
  });

  it('a number suppressed platform-wide stays out: STOP holds, START is not promised', async () => {
    // The database trigger drops the row and reports no error.
    useDb({ newsletter_subscribers: () => ({ data: [], error: null }) });
    expect(String((await reply('STOP')).body)).toContain('Have Been Opted Out');
    expect(String((await reply('START')).body)).not.toContain('Re-Subscribed');
  });
});

describe('league board snapshots', () => {
  const stored = { summary: { total_events: 3 }, standings: [{ rank: 1, player_key: 'a', points: 10 }] };

  it('is written to the columns the table has and read back', async () => {
    let row = null;
    useDb({ commander_league_board_snapshots: (ctx) => { if (ctx.op === 'upsert') row = ctx.payload; return { data: row, error: null }; } });
    const etag = await writeDbBoardSnapshot(db, LEAGUE_ID, 12, stored);
    expect(etag).toMatch(/^"lb-/);
    expect(await readDbBoardSnapshot(db, LEAGUE_ID)).toMatchObject({ etag, board: stored });
    row = { ...row, computed_at: new Date(Date.now() - 6 * 60_000).toISOString() };
    expect(await readDbBoardSnapshot(db, LEAGUE_ID)).toBeNull();
  });
});

describe('a stored board never outlives an edit', () => {
  // Stored boards never worked before 2026-12-23, so nobody saw which edits
  // left them in place: a league taken off public view would stay public.
  const league = { id: LEAGUE_ID, venue_id: 12, venues: [12], name: 'Winter League', status: 'active', scoring_system: {} };
  const dropped = () => db.recordedCalls.filter((c) => c.table === 'commander_league_board_snapshots' && c.op === 'delete').length;

  it('on a season action that does not re-score', async () => {
    useDb({ commander_leagues: league });
    expect((await call(season, { query: { id: LEAGUE_ID }, body: { action: 'lock_rules' } })).statusCode).toBe(200);
    expect(dropped()).toBe(1);
  });

  it('on an edit of the league', async () => {
    useDb({ commander_leagues: league });
    expect((await call(leagueDetail, { method: 'PUT', query: { id: LEAGUE_ID }, body: { name: 'Spring League' } })).statusCode).toBe(200);
    expect(dropped()).toBe(1);
  });
});

describe('tournament season leaderboards', () => {
  const body = { name: 'Fall', season_start: '2026-09-01', season_end: '2026-12-31' };

  it('does not report a points formula it cannot keep', async () => {
    const res = await call(leaderboards, { body: { ...body, points_formula: 'wsop_gpi' } });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('FORMULA_NOT_SAVED');
    expect(db.recordedCalls).toEqual([]);
  });

  it('saves a fixed points season in one write', async () => {
    useDb({ commander_tournament_leaderboards: (ctx) => ({ data: ctx.payload, error: null }) });
    const res = await call(leaderboards, { body: { ...body, points_formula: 'fixed_rank' } });
    expect(res.statusCode).toBe(201);
    expect(written('commander_tournament_leaderboards')).toHaveLength(1);
  });
});
