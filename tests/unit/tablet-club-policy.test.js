import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { tablePolicyErrorResponse } from '../../src/lib/commander/tableVenuePolicy';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { default: feed } = await import('../../pages/api/dealer/tablet-data');
const { default: sessions } = await import('../../pages/api/dealer/sessions/index');
const { default: batch } = await import('../../pages/api/dealer/sessions-batch');
const { default: scan } = await import('../../pages/api/dealer/scan');
const { default: seat } = await import('../../pages/api/dealer/seat');
const { default: scanIn } = await import('../../pages/api/dealer/player-scan-in');
const { default: action } = await import('../../pages/api/dealer/session-action');
const { default: addTime } = await import('../../pages/api/dealer/sessions/[id]/add-time');

const NOW = Date.parse('2026-12-14T19:00:00.000Z');
const STAFF = staffRow('tablet-policy-dealer', 42, 'dealer');
const MEMBER_ID = '33333333-3333-4333-8333-333333333333';
const TABLE_ID = '44444444-4444-4444-8444-444444444444';
const QR = 'CMD-42-TABLETPOLICY';
let db;
let headers;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 202 })));
  db = harness.reset({
    poker_venues: [{ id: 42, name: 'Test Room', venue_type: 'poker_club' }],
    commander_staff: [STAFF],
    commander_venue_settings: [{ venue_id: 42, venue_type: 'texas', time_billing_rate: 12, desk_customization: {} }],
    commander_tables: [{ id: TABLE_ID, venue_id: 42, table_number: 1, max_seats: 9, mode: 'cash', status: 'in_use', game_type: 'NLH' }],
    commander_members: [{
      id: MEMBER_ID, venue_id: 42, first_name: 'Alex', last_name: 'River',
      qr_code: QR, member_number: 'MBR-42-123', membership_status: 'active',
      membership_active: true, membership_tier: 'monthly',
      membership_expires: '2027-01-01T00:00:00.000Z', time_balance_minutes: 60,
    }],
    commander_table_sessions: [{
      id: 'session-1', venue_id: 42, table_number: 1, seat_number: 1,
      member_id: MEMBER_ID, player_name: 'Alex River', status: 'active',
      time_allocated_minutes: 60, time_added_minutes: 0,
      started_at: '2026-12-14T18:50:00.000Z', total_paused_minutes: 0,
    }],
    commander_table_seats: [],
  });
  headers = await staffHeader(STAFF);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function readRosters() {
  const query = { table: '1', venue_id: '42' };
  const one = await call(feed, { headers, query });
  const dealer = await call(sessions, { headers, query });
  const manager = await call(batch, { headers, query: { tables: '1', venue_id: '42', include_untimed: '1' } });
  for (const response of [one, dealer, manager]) expect(response.statusCode).toBe(200);
  return [one.body.data.players[0], dealer.body.data[0], manager.body.data[1][0]];
}

describe('public table policy failures', () => {
  it.each([
    ['TABLE_POLICY_UNAVAILABLE', 503, 'Unable To Check Venue Membership And Time Policy'],
    ['MEMBERSHIP_CHECK_UNAVAILABLE', 503, 'Unable To Check Membership. Please Try Again'],
    ['TIME_BILLING_NOT_REQUIRED', 400, 'Billable Time Is Not Used At This Venue'],
    ['MEMBERSHIP_NOT_ACTIVE', 400, 'Membership Is Not Active Or Has Expired'],
  ])('returns the deliberate public response for %s without leaking a caught error message', (code, status, message) => {
    expect(tablePolicyErrorResponse({ code, status: 200, message: 'private database detail' })).toEqual({
      status, body: { success: false, code, error: message },
    });
  });

  it('leaves unknown failures to the route internal-error handler', () => {
    expect(tablePolicyErrorResponse({ code: 'PGRST116', message: 'private database detail' })).toBeNull();
    expect(tablePolicyErrorResponse({ code: 'constructor' })).toBeNull();
  });
});

describe('cash tablet venue policy', () => {
  it.each(['casino', 'charity', 'home_game'])('does not show a billing clock or membership check for a %s, even with legacy Texas settings', async (type) => {
    db.tables.poker_venues[0].venue_type = type;
    db.tables.commander_members[0].membership_status = 'expired';
    for (const player of await readRosters()) {
      expect(player).toMatchObject({
        has_time_clock: false, time_remaining: null,
        is_low: false, is_critical: false, is_expired: false,
        membership_required: false, membership_valid: null,
        membership_check_status: 'not_required', membership_expired: false,
      });
    }
  });

  it('keeps the club countdown and rechecks a seated member on each read', async () => {
    for (const player of await readRosters()) {
      expect(player).toMatchObject({
        has_time_clock: true, time_remaining: 3000,
        membership_required: true, membership_valid: true, membership_check_status: 'checked',
      });
    }
    db.tables.commander_members[0].membership_expires = new Date(NOW).toISOString();
    for (const player of await readRosters()) {
      expect(player).toMatchObject({ membership_valid: false, membership_status: 'expired', membership_expired: true });
    }
  });

  it('returns informational cash counts in every roster without changing money or timing', async () => {
    Object.assign(db.tables.commander_table_sessions[0], { current_chips: 17500, last_chip_count_at: '2026-12-14T18:58:00Z' });
    for (const player of await readRosters()) {
      expect(player).toMatchObject({ current_chips: 17500, last_chip_count_at: '2026-12-14T18:58:00Z', time_remaining: 3000 });
    }
    expect(db.tables.commander_members[0].time_balance_minutes).toBe(60);
    expect(db.rpcCalls).toEqual([]);
  });

  it('keeps a floor-seated player untimed while exposing their chip-editor occupancy token', async () => {
    db.tables.commander_table_sessions = [];
    db.tables.commander_table_seats = [{
      venue_id: 42, table_number: 1, seat_number: 1, status: 'occupied', member_id: MEMBER_ID,
      player_name: 'Alex River', occupancy_id: '88888888-8888-4888-8888-888888888888', current_chips: 8500,
    }];
    for (const player of await readRosters()) {
      expect(player).toMatchObject({ current_chips: 8500, occupancy_id: '88888888-8888-4888-8888-888888888888', is_untimed_seat: true, has_time_clock: false, time_remaining: null, membership_valid: true });
    }
  });

  it('preserves paused seconds in a club countdown', async () => {
    Object.assign(db.tables.commander_table_sessions[0], {
      status: 'paused', paused_at: '2026-12-14T18:55:00.000Z', total_paused_minutes: 2,
    });
    for (const player of await readRosters()) expect(player.time_remaining).toBe(3420);
  });

  it('reports an unavailable club membership read instead of claiming the member is valid', async () => {
    db.failTables.commander_members = true;
    const response = await call(feed, { headers, query: { table: '1', venue_id: '42' } });
    expect(response.statusCode).toBe(200);
    expect(response.body.data.players[0]).toMatchObject({
      membership_required: true, membership_valid: null, membership_check_status: 'unavailable',
    });
  });

  it('does not leak the membership result to the unpaired public view', async () => {
    db.tables.commander_members[0].membership_status = 'expired';
    const response = await call(feed, { query: { table: '1', venue_id: '42' } });
    expect(response.statusCode).toBe(200);
    const player = response.body.data.players[0];
    expect(player.player_name).toBe('Alex R.');
    for (const key of ['member_id', 'membership_valid', 'membership_status', 'membership_check_status', 'membership_expires']) {
      expect(player).not.toHaveProperty(key);
    }
  });

  it('never treats a failed venue lookup as permission to skip club membership', async () => {
    db.failTables.poker_venues = true;
    const response = await call(feed, { headers, query: { table: '1', venue_id: '42' } });
    expect(response.statusCode).toBe(503);
    expect(response.body.error.code).toBe('TABLE_POLICY_UNAVAILABLE');
  });
});

describe('cash seat admission uses the same venue policy', () => {
  it.each(['casino', 'charity', 'home_game'])('allows an ordinary %s seat without a paid plan or prepaid time', async (type) => {
    db.tables.poker_venues[0].venue_type = type;
    db.tables.commander_table_sessions = [];
    Object.assign(db.tables.commander_members[0], {
      membership_status: 'expired', membership_active: false, time_balance_minutes: 0,
    });
    const lookup = await call(scan, { method: 'POST', headers, body: { qr_code: QR, table_number: 1 } });
    expect(lookup.statusCode).toBe(200);
    expect(lookup.body.data).toMatchObject({ membership_required: false, membership_valid: null, has_time_clock: false });
    const response = await call(seat, { method: 'POST', headers, body: { member_id: MEMBER_ID, table_number: 1, seat_number: 1 } });
    expect(response.statusCode).toBe(200);
    expect(response.body.data.time_minutes).toBe(0);
    expect(db.tables.commander_members[0].time_balance_minutes).toBe(0);
  });

  it.each(['casino', 'charity', 'home_game'])('uses that rule for one-scan seating at a %s', async (type) => {
    db.tables.poker_venues[0].venue_type = type;
    db.tables.commander_table_sessions = [];
    Object.assign(db.tables.commander_members[0], {
      membership_status: 'expired', membership_active: false, time_balance_minutes: 0,
    });
    const response = await call(scanIn, { method: 'POST', headers, body: { qr_code: QR, table_number: 1, seat_number: 1 } });
    expect(response.statusCode).toBe(200);
    expect(response.body.data.time_minutes).toBe(0);
  });

  it.each([
    { membership_status: 'inactive' },
    { membership_status: 'active', membership_active: false },
    { membership_status: 'active', membership_expires: 'bad-date' },
    { membership_status: 'active', membership_expires: new Date(NOW).toISOString() },
  ])('refuses invalid club membership before a seat or balance write: %j', async (patch) => {
    db.tables.commander_table_sessions = [];
    Object.assign(db.tables.commander_members[0], patch);
    const response = await call(seat, { method: 'POST', headers, body: { member_id: MEMBER_ID, table_number: 1, seat_number: 1 } });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(db.tables.commander_table_sessions).toEqual([]);
    expect(db.tables.commander_members[0].time_balance_minutes).toBe(60);
  });

  it('still honors an account ban at a venue without membership billing', async () => {
    db.tables.poker_venues[0].venue_type = 'casino';
    db.tables.commander_table_sessions = [];
    db.tables.commander_members[0].membership_status = 'banned';
    const response = await call(seat, { method: 'POST', headers, body: { member_id: MEMBER_ID, table_number: 1, seat_number: 1 } });
    expect(response.statusCode).toBe(403);
    expect(response.body.code).toBe('MEMBER_BANNED');
    expect(db.tables.commander_table_sessions).toEqual([]);
  });
});

describe('tablet tournament title data', () => {
  it('returns the real entry cost without adding the included bounty twice', async () => {
    const id = '55555555-5555-4555-8555-555555555555';
    Object.assign(db.tables.commander_tables[0], { mode: 'tournament', tournament_id: id });
    db.tables.commander_tournaments = [{
      id, venue_id: 42, name: 'Nightly Bounty', buyin_amount: 360,
      buyin_fee: 40, bounty_amount: 100, settings: { currency: 'USD' },
    }];
    const response = await call(feed, { headers, query: { table: '1', venue_id: '42' } });
    expect(response.statusCode).toBe(200);
    expect(response.body.data.tournament).toMatchObject({ name: 'Nightly Bounty', buyin_amount: 360, buyin_fee: 40, entry_cost: 400, currency: 'USD' });
    expect(response.body.data.tournament.shot_clock.enabled).toBe(false);
    db.tables.commander_tournaments[0].settings.shot_clock = { enabled: true, seconds: 25, time_bank_chips: 3, time_bank_seconds: 45 };
    const enabled = await call(feed, { headers, query: { table: '1', venue_id: '42' } });
    expect(enabled.body.data.tournament.shot_clock).toEqual({ enabled: true, seconds: 25, time_bank_chips: 3, time_bank_seconds: 45, device_target: 'table_tablet' });
  });
});

describe('cash time writes follow the venue and member policy', () => {
  // Time is sold by the desk and the floor, never by a dealer.
  const FLOOR = staffRow('tablet-policy-floor', 42, 'floor');
  let floorHeaders;
  beforeEach(async () => { db.tables.commander_staff.push(FLOOR); floorHeaders = await staffHeader(FLOOR); });
  const routes = [
    ['session action', () => call(action, { method: 'POST', headers: floorHeaders, body: { table_number: 1, seat_number: 1, action: 'add_time', minutes: 30 } })],
    ['direct add-time', () => call(addTime, { method: 'POST', headers: floorHeaders, query: { id: 'session-1' }, body: { minutes: 30 } })],
  ];
  it.each(routes)('%s refuses non-club time before a money or session RPC', async (_name, send) => {
    db.tables.poker_venues[0].venue_type = 'casino';
    const response = await send();
    expect(response.statusCode).toBe(400);
    expect(response.body.code).toBe('TIME_BILLING_NOT_REQUIRED');
    expect(db.rpcCalls).toEqual([]);
    expect(db.tables.commander_table_sessions[0].time_added_minutes).toBe(0);
    expect(db.tables.commander_members[0].time_balance_minutes).toBe(60);
  });
  it.each(routes)('%s rechecks membership before a time purchase', async (_name, send) => {
    db.tables.commander_members[0].membership_expires = new Date(NOW).toISOString();
    const response = await send();
    expect(response.statusCode).toBe(400);
    expect(response.body.code).toBe('MEMBERSHIP_NOT_ACTIVE');
    expect(db.rpcCalls).toEqual([]);
    expect(db.tables.commander_table_sessions[0].time_added_minutes).toBe(0);
    expect(db.tables.commander_members[0].time_balance_minutes).toBe(60);
  });
});
