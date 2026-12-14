import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeDb, makeRes, filterValue, staffRows } from '../helpers/c2Harness';

process.env.COMMANDER_STAFF_SESSION_SECRET = 'test-only-tablet-roster-secret';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only-tablet-roster-key';

let db;
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({ from: (table) => db.client.from(table) }),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (table) => db.client.from(table) }),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));

const { signDeviceCredential } = await import('../../src/lib/commander/deviceCredential');
const { signStaffSession } = await import('../../src/lib/commander/auth');
const { default: feed } = await import('../../pages/api/dealer/tablet-data');
const { default: dealer } = await import('../../pages/api/dealer/sessions/index');
const { default: batch } = await import('../../pages/api/dealer/sessions-batch');

const staff = { id: 'dealer-1', venue_id: 42, role: 'dealer' };
const pairing = '1111222233334444';
const table = { id: 'table-a', venue_id: 42, table_number: 3, mode: 'cash' };
const member = { id: 'member', user_id: 'profile', membership_status: 'active' };
const avatar = 'https://smarter.poker/avatars/free/lion.webp';
const error = { data: null, error: { message: 'private database error' } };
const rows = (data) => ({ data, error: null });
const device = () => ({ 'x-device-credential': signDeviceCredential({
  kind: 'tablet', venue_id: 42, table_number: 3, version: 1, pairing_id: pairing,
}) });
async function read(handler, headers = device(), query = {}) {
  const res = makeRes();
  await handler({ method: 'GET', headers, query: { table: '3', venue_id: '42', ...query } }, res);
  return res;
}

beforeEach(() => {
  db = makeDb();
  db.on('commander_staff', staffRows([staff]));
  db.on('commander_venue_settings', () => rows({ desk_customization: { tc_config: { device_credential_version: 1 } } }));
  db.on('commander_tables', () => rows([table]));
  db.on('commander_table_sessions', () => rows([]));
  db.on('commander_table_seats', (calls) => rows(filterValue(calls, 'eq', 'status') === 'occupied'
    ? [{ table_number: 3, seat_number: 2, player_name: 'Ava Lane', member_id: member.id }]
    : []));
  db.on('commander_members', () => rows([member]));
  db.on('profiles', () => rows([{ id: member.user_id, avatar_url: avatar }]));
});

describe('tablet roster integrity', () => {
  it.each(['commander_table_sessions', 'commander_table_seats', 'commander_tournament_entries'])(
    'refuses an incomplete roster when %s is unavailable', async (source) => {
      if (source === 'commander_tournament_entries') {
        db.on('commander_tables', () => rows([{ ...table, mode: 'tournament', tournament_id: 'series' }]));
      }
      db.on(source, () => error);
      const res = await read(feed);
      expect(res.statusCode).toBe(503);
      expect(res.body).toMatchObject({ success: false, error: { code: 'TABLE_ROSTER_UNAVAILABLE' } });
      expect(res.body.data).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toContain(error.error.message);
    }
  );

  it('an empty tournament stays empty even if an unrelated cash source is down', async () => {
    db.on('commander_tables', () => rows([{ ...table, mode: 'tournament', tournament_id: 'series' }]));
    db.on('commander_table_sessions', () => error);
    db.on('commander_tournament_entries', () => rows([]));
    const res = await read(feed);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.players).toEqual([]);
    expect(db.reads('commander_table_sessions')).toHaveLength(0);
  });

  it('hydrates the same untimed seat on dealer and paired tablets without leaking member or profile IDs', async () => {
    const paired = await read(feed);
    const cash = await read(dealer);
    for (const seats of [paired.body.data.players, cash.body.data]) {
      expect(seats).toEqual([expect.objectContaining({
        seat_number: 2, avatar_url: avatar, time_remaining: null, is_untimed_seat: true,
      })]);
      expect(seats[0]).not.toHaveProperty('member_id');
      expect(seats[0]).not.toHaveProperty('user_id');
    }
    const anon = await read(feed, {});
    expect(anon.body.data.players[0].avatar_url).toBeUndefined();
    expect(db.reads('profiles')).toHaveLength(2);
    for (const { calls } of db.reads('commander_members')) {
      expect(filterValue(calls, 'eq', 'venue_id')).toBe('42');
      expect(filterValue(calls, 'in', 'id')).toEqual(['member']);
    }
  });

  it('includes untimed seats only on opted-in cash tables, with one query and no mirrored duplicate', async () => {
    const headers = { 'x-staff-session': JSON.stringify(signStaffSession(staff)) };
    const params = { tables: '3,4,5' };
    db.on('commander_tables', () => rows([table, { ...table, table_number: 4 }, { ...table, table_number: 5, tournament_id: 'series' }]));
    db.on('commander_table_sessions', () => rows([{ id: 'session', table_number: 4, seat_number: 2, started_at: new Date().toISOString() }]));
    db.on('commander_table_seats', () => rows([3, 4, 5].map((n) => ({
      table_number: n, seat_number: 2, member_id: 'member', player_name: 'Ava Lane',
    }))));
    const regular = await read(batch, headers, params);
    expect(regular.body.data[3]).toEqual([]);
    expect(db.reads('commander_table_seats')).toHaveLength(0);
    const opted = await read(batch, headers, { ...params, include_untimed: '1' });
    expect(opted.body.data[3]).toEqual([expect.objectContaining({ avatar_url: avatar, is_untimed_seat: true, membership_status: 'active' })]);
    expect(opted.body.data[4]).toEqual([expect.objectContaining({ session_id: 'session' })]);
    expect(opted.body.data[5]).toEqual([]);
    const occupiedReads = db.reads('commander_table_seats');
    expect(occupiedReads).toHaveLength(1);
    expect(filterValue(occupiedReads[0].calls, 'eq', 'venue_id')).toBe('42');
    expect(filterValue(occupiedReads[0].calls, 'eq', 'status')).toBe('occupied');
  });

  it('keeps a cash roster from a previous mode off a tournament table', async () => {
    const headers = { 'x-staff-session': JSON.stringify(signStaffSession(staff)) };
    db.on('commander_tables', () => rows([{ ...table, tournament_id: 'series' }]));
    db.on('commander_table_sessions', () => rows([{
      id: 'stale', table_number: 3, seat_number: 2, started_at: new Date().toISOString(), member_id: member.id,
    }]));
    const opted = await read(batch, headers, { tables: '3', include_untimed: '1' });
    expect(opted.body.data[3]).toEqual([]);
    expect((await read(dealer)).body.data).toEqual([]);
    expect(db.reads('profiles')).toHaveLength(0);
  });

  it('a lobby kiosk only sees the public roster, while its club binding still applies', async () => {
    const headers = { 'x-device-credential': signDeviceCredential({ kind: 'kiosk', venue_id: 42, version: 1 }) };
    const res = await read(feed, headers);
    expect(res.body.data.access).toBe('public');
    expect(res.body.data.players[0].player_name).toBe('Ava L.');
    expect(db.reads('commander_members')).toHaveLength(0);
    expect((await read(feed, headers, { venue_id: '43' })).statusCode).toBe(403);
  });

  it('keeps a table-wide reassignment only if it happened after this tablet was paired', async () => {
    const headers = device();
    const now = Date.now();
    db.on('commander_venue_settings', () => rows({ desk_customization: { tc_config: {
      device_credential_version: 1, revoked_table_versions: { 3: now },
    } } }));
    const reassignment = { metadata: { from_table: 3, revoked_device_id: null, to_table: 8 } };
    db.on('commander_audit_logs', () => rows([{ ...reassignment, created_at: new Date(now - 60000).toISOString() }]));
    expect((await read(feed, headers)).body.reassigned_to_table).toBeNull();
    db.on('commander_audit_logs', () => rows([{ ...reassignment, created_at: new Date(now).toISOString() }]));
    expect((await read(feed, headers)).body.reassigned_to_table).toBe(8);
  });

  it('never suggests a second device’s reassignment at the same table', async () => {
    db.on('commander_venue_settings', () => rows({ desk_customization: { tc_config: {
      device_credential_version: 1, revoked_device_ids: { [pairing]: new Date().toISOString() },
    } } }));
    db.on('commander_audit_logs', () => rows([
      { metadata: { from_table: 3, revoked_device_id: null, to_table: 10 } },
      { metadata: { from_table: 3, revoked_device_id: '5555666677778888', to_table: 9 } },
      { metadata: { from_table: 3, revoked_device_id: pairing, to_table: 2 } },
    ]));
    const res = await read(feed);
    expect(res.statusCode).toBe(401);
    expect(res.body.reassigned_to_table).toBe(2);
  });
});
