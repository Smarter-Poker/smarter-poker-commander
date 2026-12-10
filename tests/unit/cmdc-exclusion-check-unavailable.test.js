/**
 * Route audit 2026-12-10 (CMD-C). checkPlayerSelfExclusion logged a failed
 * lookup and then answered "not excluded", so an exclusion record that could
 * not be read let an excluded or banned player onto a list. The verdict now
 * carries `unavailable: true`, and the routes refuse on it with 503:
 * POST /api/waitlist/public-join and POST /api/squads/[id]/submit (and the
 * three other callers, which use the same two lines).
 * Real library, real handlers, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/remoteHold', () => ({
  loadRemoteHoldMinutes: async () => 60,
  expireRemoteHolds: async () => null,
}));
vi.mock('../../src/lib/commander/twilio', () => ({ sendSMS: vi.fn(), isTwilioConfigured: () => false, sendSeatNotification: vi.fn() }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn(), isOneSignalConfigured: () => false }));

const { checkPlayerSelfExclusion } = await import('../../src/lib/commander/selfExclusionGuard.js');
const { default: submit } = await import('../../pages/api/squads/[id]/submit.js');
const { default: publicJoin } = await import('../../pages/api/waitlist/public-join.js');

const member = (id, player, phone = null) => ({ id, group_id: 'sq-1', player_id: player, member_status: 'active', joined_at: '2026-12-01T00:00:00Z', profiles: { id: player, display_name: `Player ${player}`, phone } });

beforeEach(() => {
  resetWithExtras({
    poker_venues: [{ id: 12, name: 'Test Room', commander_enabled: true, is_active: true }],
    profiles: [{ id: 'user-lead', display_name: 'Lee Lead', phone: '5550101' }],
    commander_waitlist_groups: [{ id: 'sq-1', venue_id: 12, leader_id: 'user-lead', game_type: 'nlh', stakes: '1/3', group_status: 'forming', invite_code: 'SECRET1' }],
    commander_waitlist_group_members: [member('gm-1', 'user-lead'), member('gm-2', 'user-two', '5550102')],
    commander_waitlist: [],
    commander_self_exclusions: [],
    commander_members: [],
    commander_venue_settings: [{ venue_id: 12, room_open: true }],
    commander_tables: [{ id: 'test-table', table_number: 20, venue_id: 12, status: 'in_use', game_type: 'nlh', stakes: '1/3' }],
    commander_games: [{ id: 'cash', table_id: 'test-table', venue_id: 12, status: 'running', game_type: 'nlh', stakes: '1/3' }],
  });
  harness.db.users['token-lead'] = { id: 'user-lead', email: 'lead@example.test' };
});

const list = () => harness.db.tables.commander_waitlist;
const sendSquad = () => call(submit, { method: 'POST', query: { id: 'sq-1' }, headers: { authorization: 'Bearer token-lead' } });
const join = () => call(publicJoin, {
  method: 'POST', headers: { authorization: 'Bearer token-lead' },
  body: { venue_id: 12, game_type: 'nlh', stakes: '1/3' },
});

describe('checkPlayerSelfExclusion says when it could not check', () => {
  it('an exclusion table that cannot be read is reported as unavailable, not as clear', async () => {
    harness.db.failTables.commander_self_exclusions = true;
    const verdict = await checkPlayerSelfExclusion(harness.client(), { venueId: 12, playerId: 'user-two' });
    expect(verdict.excluded).toBe(false);
    expect(verdict.unavailable).toBe(true);
  });

  it('a member table that cannot be read is reported as unavailable too', async () => {
    harness.db.failTables.commander_members = true;
    const verdict = await checkPlayerSelfExclusion(harness.client(), { venueId: 12, playerPhone: '5550102' });
    expect(verdict.unavailable).toBe(true);
  });

  it('a clean read is not unavailable', async () => {
    const verdict = await checkPlayerSelfExclusion(harness.client(), { venueId: 12, playerId: 'user-two', playerPhone: '5550102' });
    expect(verdict.excluded).toBe(false);
    expect(verdict.unavailable).toBe(false);
  });
});

describe('an unreadable exclusion record refuses the join', () => {
  it('restricted: POST /api/squads/[id]/submit answers 503 and puts nobody on the list', async () => {
    harness.db.failTables.commander_self_exclusions = true;
    const res = await sendSquad();
    expect(res.statusCode).toBe(503);
    expect(res.body.error.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');
    harness.db.failTables.commander_self_exclusions = false;
    expect(list()).toHaveLength(0);
    expect(harness.db.tables.commander_waitlist_groups[0].group_status).toBe('forming');
  });

  it('restricted: POST /api/waitlist/public-join answers 503 and adds no row', async () => {
    harness.db.failTables.commander_self_exclusions = true;
    const res = await join();
    expect(res.statusCode).toBe(503);
    expect(res.body.error.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');
    harness.db.failTables.commander_self_exclusions = false;
    expect(list()).toHaveLength(0);
  });

  it('allowed: with the records readable the squad goes on the list', async () => {
    const res = await sendSquad();
    expect(res.statusCode).toBeLessThan(300);
    expect(list().length).toBeGreaterThan(0);
  });

  it('allowed: with the records readable a player joins', async () => {
    const res = await join();
    expect(res.statusCode).toBeLessThan(300);
    expect(list().length).toBeGreaterThan(0);
  });
});
