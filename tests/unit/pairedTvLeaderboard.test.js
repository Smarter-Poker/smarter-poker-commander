import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdg } from './helpers/cmdgHarness';
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
import hours from '../../pages/api/members/hours';
import career from '../../pages/api/leagues/career';
import leagues from '../../pages/api/leagues/index';
import members from '../../pages/api/members/index';
import houseRules from '../../pages/api/tables/house-rules';
import { signDeviceCredential } from '../../src/lib/commander/deviceCredential';
import { tvLeague, tvLeagueBoard, tvRoster } from '../../src/lib/commander/tvLeaderboardRead';

const tv = (venue = 42) => ({ 'x-device-credential': signDeviceCredential({ kind: 'tv', venue_id: venue, version: 2, device_id: 'tv-wall01' }) });
const SECRETS = ['Zebra', 'M-9001', 'private-', 'organizer'];
const clean = (value) => { const out = JSON.stringify(value); for (const secret of SECRETS) expect(out).not.toContain(secret); };

describe('a paired TV fills its own Leaderboard', () => {
  beforeEach(() => resetCmdg({
    commander_venue_settings: [42, 43].map((venue_id) => ({ venue_id, desk_customization: { tc_config: { device_credential_version: 2, table_house_rules: { 1: ['straddle'] } } } })),
    commander_members: [{ id: 'private-id', venue_id: 42, user_id: 'private-user', first_name: 'Sophia', last_name: 'Zebra', member_number: 'M-9001', phone: 'private-phone', email: 'private-mail', membership_status: 'active', membership_tier: 'gold', total_visits: 9, total_hours_played: 31, last_visit: new Date().toISOString(), created_at: '2026-01-01T00:00:00Z' }],
    commander_player_sessions: [], commander_leagues: [{ id: 'lg-1', venue_id: 42, venues: [], name: 'Winter League', organizer_id: 'organizer-9', status: 'active', prize_pool: 500, scoring_system: { player_aliases: { 'private-key': 'x' } }, created_at: '2026-01-01T00:00:00Z' }],
    commander_league_standings: [], commander_league_event_results: [],
  }));

  it('reads hours and the visit boards, with names shortened and nothing personal', async () => {
    const roster = harness.db.tables.commander_members;
    roster.unshift({ ...roster[0], id: 'retired', first_name: 'Hidden', total_hours_played: 999, commander_unlisted: true });
    const res = await call(hours, { method: 'GET', query: { venue_id: '42', limit: '500' }, headers: tv() });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.players).toHaveLength(1);
    expect(res.body.data.players[0]).toMatchObject({ first_name: 'Sophia', last_name: 'Z', total_hours: 31, visit_count: 9 });
    expect(res.body.data).toMatchObject({ roster_total: 1, roster: [{ first_name: 'Sophia', last_name: 'Z', total_visits: 9 }] });
    clean(res.body);
    expect(harness.db.writes).toEqual([]);
  });
  it('reads its own career board with a credential only, and never another room', async () => {
    const own = await call(career, { method: 'GET', query: { venue_id: '42' }, headers: tv() });
    expect(own.statusCode).toBe(200);
    clean(own.body);
    expect((await call(career, { method: 'GET', query: { venue_id: '43' }, headers: tv(42) })).statusCode).toBe(403);
    expect((await call(career, { method: 'GET', query: { venue_id: '42' }, headers: {} })).statusCode).toBe(401);
  });
  it('reads its leagues and table rules without staff fields', async () => {
    const list = await call(leagues, { method: 'GET', query: { venue_id: '42', status: 'active' }, headers: tv() });
    expect(list.statusCode).toBe(200);
    expect(list.body.data.leagues[0]).toMatchObject({ id: 'lg-1', name: 'Winter League' });
    clean(list.body);
    const rules = await call(houseRules, { method: 'GET', query: { venue_id: '42' }, headers: tv() });
    expect(rules.statusCode).toBe(200);
    expect(rules.body.data.rules_by_table).toEqual({ 1: ['straddle'] });
  });
  it('cannot read another room, change anything, or open the staff roster; no credential reads nothing', async () => {
    expect((await call(hours, { method: 'GET', query: { venue_id: '43' }, headers: tv(42) })).statusCode).toBe(403);
    for (const [route, body] of [[leagues, { name: 'X' }], [houseRules, { venue_id: 42, table_number: 1, rule_key: 'straddle' }]]) {
      expect([401, 403]).toContain((await call(route, { method: 'POST', query: {}, body, headers: tv() })).statusCode);
    }
    expect([401, 403]).toContain((await call(members, { method: 'GET', query: { venue_id: '42' }, headers: tv() })).statusCode);
    expect((await call(hours, { method: 'GET', query: { venue_id: '42' }, headers: {} })).statusCode).toBe(401);
    expect(harness.db.writes).toEqual([]);
  });
  it('a league board keeps what the wall prints and drops the rest', () => {
    const board = tvLeagueBoard({
      league: { id: 'lg', name: 'Winter', organizer_id: 'organizer-9', scoring_system: { player_aliases: { 'private-a': 'b' } } },
      standings: Array.from({ length: 20 }, (_, i) => ({ rank: i + 1, player_name: 'Sophia Zebra', player_id: 'private-p', player_key: 'private-k', member_id: 'private-m', points: 90 - i })),
      summary: { total_players: 20, prize_pool: 500, dues_collected: 'private-dues' }, secondary_awards: { iron_man: { player_name: 'Sophia Zebra', player_key: 'private-k', events_played: 4 } },
      memberships: [{ player_name: 'Zebra' }], disputes: [{ note: 'private-note' }], payout_ladder: [{ place: 1, amount: 300, player_name: 'Zebra' }],
    });
    expect(board.standings).toHaveLength(13);
    expect(board).toMatchObject({ summary: { total_players: 20, prize_pool: 500 }, secondary_awards: { iron_man: { player_name: 'Sophia Z.', events_played: 4 } }, payout_ladder: [{ place: 1, amount: 300 }] });
    clean(board);
    expect(tvLeague({ scoring_system: { practice: true } }).scoring_system.practice).toBe(true);
  });
  it('sends only members on a board, however big the room', () => {
    const many = Array.from({ length: 900 }, (_, i) => ({ first_name: `P${i}`, last_name: 'Zebra', membership_status: 'active', membership_tier: 'daily', total_visits: i }));
    const out = tvRoster(many);
    expect(out.roster_total).toBe(900);
    expect(out.roster.map((m) => m.total_visits)).toEqual(Array.from({ length: 12 }, (_, i) => 899 - i));
  });
});
