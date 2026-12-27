/**
 * Route audit 2026-12-10 (CMD-H): home games.
 *  - POST /api/home-games/approve-rsvp approved a seat past max_players. The
 *    database trigger then turned the approval into a waitlist entry while the
 *    route answered "Approved, Address Unlocked". It now refuses past the cap
 *    (GAME_FULL), counted as the trigger counts (guests included), and reports
 *    the database's outcome when the trigger moved the player.
 *  - PUT /api/home-games/events/[id] { action: 'complete' } ran
 *    increment_home_game_stats every time it was sent, adding the same game
 *    to every attendee's and the host's counts again.
 *  - /api/home-games/recurring accepted any membership row that was not
 *    banned (pending, declined, removed) as a series host.
 * Pre-fix run: CMDH_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdh, routePath } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: approveRsvp } = await import(routePath('pages/api/home-games/approve-rsvp.js'));
const { default: eventRoute } = await import(routePath('pages/api/home-games/events/[id].js'));
const { default: recurring } = await import(routePath('pages/api/home-games/recurring.js'));

const GROUP = '11111111-1111-4111-8111-111111111111';
const GAME = '22222222-2222-4222-8222-222222222222';
const R = (n) => `33333333-3333-4333-8333-33333333333${n}`;
const auth = (t) => ({ authorization: `Bearer ${t}` });

let rsvps;
beforeEach(() => {
  rsvps = [
    { id: R(1), game_id: GAME, user_id: 'p1', response: 'yes', is_confirmed: true, bringing_guests: 1 },
    { id: R(2), game_id: GAME, user_id: 'p2', response: 'yes', is_confirmed: true, bringing_guests: 0 },
    { id: R(3), game_id: GAME, user_id: 'p3', response: 'waitlist', is_confirmed: false, bringing_guests: 0 },
  ];
  resetCmdh({
    commander_home_groups: [{ id: GROUP, owner_id: 'host', name: 'Thursday Game' }],
    commander_home_games: [{ id: GAME, group_id: GROUP, host_id: 'host', title: 'Thursday', max_players: 4, status: 'scheduled', address: '1 Main St' }],
    commander_home_rsvps: rsvps,
    commander_home_members: [
      { id: 'm-host', group_id: GROUP, user_id: 'host', role: 'owner', status: 'approved' },
      { id: 'm-gone', group_id: GROUP, user_id: 'gone-admin', role: 'admin', status: 'removed', can_host: true },
    ],
  }, {
    'tok-host': { id: 'host', email: 'host@example.invalid' },
    'tok-gone': { id: 'gone-admin', email: 'gone@example.invalid' },
  });
});

describe('POST /api/home-games/approve-rsvp honours the seat cap', () => {
  it('restricted: approving a fourth player into a 4-seat game with 3 seats taken plus guests is refused', async () => {
    // p1 + guest + p2 = 3 seats; p3 with a guest would make 5.
    harness.db.tables.commander_home_rsvps[2].bringing_guests = 1;
    const res = await call(approveRsvp, { method: 'POST', headers: auth('tok-host'), body: { rsvp_id: R(3), action: 'approve' } });
    expect(res.statusCode).toBe(409);
    expect(harness.db.tables.commander_home_rsvps[2].response).toBe('waitlist');
    expect(JSON.stringify(res.body)).not.toMatch(/—/);
  });
  it('allowed: approving into the last seat works without unlocking the address', async () => {
    const res = await call(approveRsvp, { method: 'POST', headers: auth('tok-host'), body: { rsvp_id: R(3), action: 'approve' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.address_unlocked_for_guest).toBe(false);
    expect(res.body.message).not.toMatch(/—/);
  });
});

describe('PUT /api/home-games/events/[id] complete counts a game once', () => {
  const complete = () => call(eventRoute, { method: 'PUT', query: { id: GAME }, headers: auth('tok-host'), body: { action: 'complete' } });
  it('restricted: a second complete does not record the game again', async () => {
    const first = await complete();
    expect(first.statusCode).toBe(200);
    const second = await complete();
    expect(second.statusCode).toBe(409);
    expect(harness.db.rpcCalls.filter((c) => c.fn === 'increment_home_game_stats')).toHaveLength(1);
  });
});

describe('/api/home-games/recurring needs an approved membership', () => {
  it('restricted: a removed admin row cannot read series controls', async () => {
    const res = await call(recurring, { method: 'GET', query: { group_id: GROUP }, headers: auth('tok-gone') });
    expect(res.statusCode).toBe(403);
  });
  it('restricted: a removed admin row cannot cancel another player\'s RSVP', async () => {
    const res = await call(recurring, { method: 'POST', headers: auth('tok-gone'), body: { action: 'cancel_and_promote', game_id: GAME, rsvp_id: R(2) } });
    expect(res.statusCode).toBe(403);
    expect(harness.db.tables.commander_home_rsvps[1].response).toBe('yes');
  });
  it('allowed: the group owner reads them', async () => {
    const res = await call(recurring, { method: 'GET', query: { group_id: GROUP }, headers: auth('tok-host') });
    expect(res.statusCode).toBe(200);
  });
});

describe('Home Game night transitions', () => {
  const start = () => call(eventRoute, { method:'PUT', query:{id:GAME}, headers:auth('tok-host'), body:{action:'start'} });
  it('starts once', async () => {
    expect((await start()).statusCode).toBe(200);
    expect((await start()).statusCode).toBe(409);
  });
  it.each(['completed','cancelled'])('never reopens a %s game', async status => {
    harness.db.tables.commander_home_games[0].status = status;
    expect((await start()).statusCode).toBe(409);
    expect(harness.db.tables.commander_home_games[0].status).toBe(status);
  });
  it('denies a removed manager before reading the host dashboard', async () => {
    const { default: summary } = await import('../../pages/api/home-games/host-summary');
    const res = await call(summary, {method:'GET',query:{group_id:GROUP},headers:auth('tok-gone')});
    expect(res.statusCode).toBe(403);
  });
});

describe('Home Game series scheduling',()=>{
  const schedule=(options={},token='tok-host')=>call(recurring,{method:'POST',headers:auth(token),body:{
    group_id:GROUP,action:'schedule_series',start_date:'2096-01-31',start_time:'19:00',count:3,cadence:'monthly',...options
  }});
  it('keeps the monthly anchor, does not duplicate dates or invent stakes',async()=>{
    const result=await schedule();
    expect(result.statusCode).toBe(200);
    expect(result.body.data.created.map(g=>g.scheduled_date)).toEqual(['2096-01-31','2096-02-29','2096-03-31']);
    expect(result.body.data.created[0].stakes).toBeNull();
    const again=await schedule();
    expect(again.body.data.created_count).toBe(0);
    expect(again.body.data.skipped_dates).toEqual(['2096-01-31','2096-02-29','2096-03-31']);
  });
  it('blocks removed admins, invalid times, past dates and excessive counts before writing',async()=>{
    expect((await schedule({},'tok-gone')).statusCode).toBe(403);
    for(const body of [{start_time:'25:00'},{start_date:'2020-01-01'},{count:13},{count:0},{count:1.2}])
      expect((await schedule(body)).statusCode).toBe(400);
    expect(harness.db.tables.commander_home_games).toHaveLength(1);
  });
});
