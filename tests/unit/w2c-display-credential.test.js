/**
 * Wave 2 (2026-12-08): the display heartbeat and content routes trusted a
 * device id of the form `tablet-<room>-table-<n>`. Heartbeats now need a staff
 * session or a paired floor device of the same room; content gives a caller
 * with neither only the public lobby view of a listed room.
 * Real handlers, real auth.js and deviceCredential.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { signDeviceCredential, parseDeviceCredential, DEVICE_CREDENTIAL_TTL_MS } = await import('../../src/lib/commander/deviceCredential');
const { default: heartbeat } = await import(process.env.W2C_HEARTBEAT || '../../pages/api/displays/heartbeat.js');
const { default: heartbeatById } = await import(process.env.W2C_HEARTBEAT_ID || '../../pages/api/displays/[deviceId]/heartbeat.js');
const { default: content } = await import(process.env.W2C_CONTENT || '../../pages/api/displays/[deviceId]/content.js');

const FLOOR_A = staffRow('floor-a', 12, 'floor');
const FLOOR_B = staffRow('floor-b', 34, 'floor');
const device = (venue_id, table_number) => ({ 'x-device-credential': signDeviceCredential({ kind: 'tablet', venue_id, table_number, version: 0 }) });
const displayRow = (id) => harness.db.tables.commander_table_displays.find((d) => d.device_id === id);

beforeEach(() => {
  harness.reset({
    commander_staff: [FLOOR_A, FLOOR_B],
    poker_venues: [{ id: 12, is_active: true }, { id: 34, is_active: true }, { id: 56, is_active: false }],
    commander_venue_settings: [],
    commander_table_displays: [
      { id: 'disp-a3', device_id: 'tablet-12-table-3', venue_id: 12, is_online: false, last_heartbeat: null, display_mode: 'waitlist', rotation_screens: ['waitlist'], rotation_interval: 30, commander_tables: { id: 'tbl-a3', table_number: 3, table_name: 'Three' } },
      { id: 'disp-a4', device_id: 'tablet-12-table-4', venue_id: 12, is_online: false, last_heartbeat: null, display_mode: 'waitlist' },
      { id: 'disp-tv', device_id: 'tv-lobby-9f2c', venue_id: 12, is_online: false, last_heartbeat: null, display_mode: 'waitlist' },
      { id: 'disp-b1', device_id: 'tablet-34-table-1', venue_id: 34, is_online: false, last_heartbeat: null, display_mode: 'waitlist' },
      { id: 'disp-h1', device_id: 'tablet-56-table-1', venue_id: 56, is_online: false, last_heartbeat: null, display_mode: 'waitlist' },
    ],
    commander_games: [{ id: 'game-1', venue_id: 12, game_type: 'NLH', stakes: '1/3', status: 'running', current_players: 5, max_players: 9 }],
    commander_waitlist: [{ id: 'wl-1', venue_id: 12, game_type: 'NLH', stakes: '1/3', player_name: 'Patricia Longname', position: 1, status: 'waiting', estimated_wait_minutes: 10 }],
  });
});

describe('POST /api/displays/heartbeat', () => {
  it('restricted: a caller with no session and no device credential is refused and nothing is written', async () => {
    const res = await call(heartbeat, { method: 'POST', body: { table_number: 3, venue_id: 12 } });
    expect(res.statusCode).toBe(401);
    expect(displayRow('tablet-12-table-3').is_online).toBe(false);
  });

  it('restricted: staff of another room cannot mark this room\'s display online', async () => {
    const res = await call(heartbeat, { method: 'POST', body: { device_id: 'tablet-12-table-3', venue_id: 12 }, headers: await staffHeader(FLOOR_B) });
    expect(res.statusCode).toBe(403);
    expect(displayRow('tablet-12-table-3').is_online).toBe(false);
  });

  it('restricted: a tablet paired to table 3 cannot report table 4 or another room', async () => {
    const other = await call(heartbeat, { method: 'POST', body: { table_number: 4 }, headers: device(12, 3) });
    expect(other.statusCode).toBe(403);
    expect(displayRow('tablet-12-table-4').is_online).toBe(false);
    const cross = await call(heartbeat, { method: 'POST', body: { device_id: 'tablet-34-table-1', venue_id: 34 }, headers: device(12, 3) });
    expect(cross.statusCode).toBe(403);
    expect(displayRow('tablet-34-table-1').is_online).toBe(false);
  });

  it('restricted: a forged device credential is refused, not served as a stranger', async () => {
    const res = await call(heartbeat, { method: 'POST', body: { table_number: 3 }, headers: { 'x-device-credential': 'abc.def' } });
    expect(res.statusCode).toBe(401);
    expect(res.body.error.code).toBe('DEVICE_CREDENTIAL_INVALID');
  });

  it('legitimate: a TV in a browser signed in to the room reports itself', async () => {
    const res = await call(heartbeat, { method: 'POST', body: { device_id: 'tv-lobby-9f2c', venue_id: 12 }, headers: await staffHeader(FLOOR_A) });
    expect(res.statusCode).toBe(200);
    expect(displayRow('tv-lobby-9f2c').is_online).toBe(true);
  });

  it('legitimate: a paired tablet reports its own table, room taken from the credential', async () => {
    const res = await call(heartbeat, { method: 'POST', body: { table_number: 3 }, headers: device(12, 3) });
    expect(res.statusCode).toBe(200);
    expect(displayRow('tablet-12-table-3').is_online).toBe(true);
  });
});

describe('POST /api/displays/[deviceId]/heartbeat', () => {
  it('restricted: anonymous is refused', async () => {
    const res = await call(heartbeatById, { method: 'POST', query: { deviceId: 'tablet-12-table-3' }, body: { venue_id: 12 } });
    expect(res.statusCode).toBe(401);
    expect(displayRow('tablet-12-table-3').is_online).toBe(false);
  });

  it('restricted: another room\'s staff is refused', async () => {
    const res = await call(heartbeatById, { method: 'POST', query: { deviceId: 'tablet-12-table-3' }, body: { venue_id: 12 }, headers: await staffHeader(FLOOR_B) });
    expect(res.statusCode).toBe(403);
    expect(displayRow('tablet-12-table-3').is_online).toBe(false);
  });

  it('legitimate: same-room staff and the paired tablet both succeed', async () => {
    const a = await call(heartbeatById, { method: 'POST', query: { deviceId: 'tv-lobby-9f2c' }, body: { venue_id: 12 }, headers: await staffHeader(FLOOR_A) });
    expect(a.statusCode).toBe(200);
    const b = await call(heartbeatById, { method: 'POST', query: { deviceId: 'tablet-12-table-3' }, body: {}, headers: device(12, 3) });
    expect(b.statusCode).toBe(200);
    expect(displayRow('tablet-12-table-3').is_online).toBe(true);
  });
});

describe('GET /api/displays/[deviceId]/content', () => {
  const get = (deviceId, headers = {}) => call(content, { method: 'GET', query: { deviceId, screen: 'waitlist' }, headers });

  it('restricted: a stranger gets the public view only, with no row ids', async () => {
    const res = await get('tablet-12-table-3');
    expect(res.statusCode).toBe(200);
    expect(res.body.access).toBe('public');
    expect(res.body.data.display_id).toBeUndefined();
    expect(res.body.data.table).toEqual({ table_number: 3, table_name: 'Three' });
    expect(res.body.data.content.games[0].id).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('Longname');
    expect(res.body.data.content.waitlist['NLH-1/3'][0].name).toBe('Patricia L.');
  });

  it('restricted: a stranger gets nothing for an unlisted room', async () => {
    const res = await get('tablet-56-table-1');
    expect(res.statusCode).toBe(404);
  });

  it('restricted: a stranger is refused when the room listing cannot be read', async () => {
    harness.db.failTables.poker_venues = true;
    const res = await get('tablet-12-table-3');
    expect(res.statusCode).toBe(503);
  });

  it('restricted: staff or a device of another room is refused', async () => {
    expect((await get('tablet-12-table-3', await staffHeader(FLOOR_B))).statusCode).toBe(403);
    expect((await get('tablet-12-table-3', device(34, 1))).statusCode).toBe(403);
  });

  it('restricted: a forged device credential is refused', async () => {
    const res = await get('tablet-12-table-3', { 'x-device-credential': 'abc.def' });
    expect(res.statusCode).toBe(401);
  });

  it('legitimate: same-room staff and the paired device get the full payload', async () => {
    const staff = await get('tablet-12-table-3', await staffHeader(FLOOR_A));
    expect(staff.statusCode).toBe(200);
    expect(staff.body.access).toBe('staff');
    expect(staff.body.data.display_id).toBe('disp-a3');
    expect(staff.body.data.content.games[0].id).toBe('game-1');
    const dev = await get('tablet-12-table-3', device(12, 3));
    expect(dev.statusCode).toBe(200);
    expect(dev.body.access).toBe('device');
    expect(dev.body.data.content.waitlist['NLH-1/3'][0].name).toBe('Patricia L.');
  });
});

const renewDeviceId = 'tv-lobby-9f2c';
describe.each([['standard', heartbeat], ['device', heartbeatById]])('%s TV credential lifecycle', (_name, handler) => {
  const ping = (token, deviceId = renewDeviceId) => call(handler, { method: 'POST', query: { deviceId }, body: { device_id: deviceId, venue_id: 12 }, headers: { 'x-device-credential': token } });
  const tokenFor = (kind = 'tv', age = DEVICE_CREDENTIAL_TTL_MS - 86400000) => signDeviceCredential({ kind, venue_id: 12, device_id: renewDeviceId, pairing_id: kind === 'kiosk' ? renewDeviceId : 'stable-pair-id', version: 0, issued_at: Date.now() - age });
  it.each(['tv', 'kiosk'])('renews a registered near-expiry %s without changing its authority or pairing identity', async kind => {
    const original = tokenFor(kind);
    const res = await ping(original);
    expect(res.statusCode).toBe(200);
    const renewed = res.body.credential_renewal;
    expect(renewed?.token).toBeTruthy();
    const before = parseDeviceCredential(original).credential;
    const after = parseDeviceCredential(renewed.token).credential;
    for (const key of ['kind', 'venue_id', 'table_number', 'device_id', 'version', 'pairing_id']) expect(after[key]).toEqual(before[key]);
    expect(after.issued_at).toBeGreaterThan(before.issued_at);
    expect(after.expires_at - after.issued_at).toBe(DEVICE_CREDENTIAL_TTL_MS);
    expect(renewed.device_id).toBe(renewDeviceId);
  });
  it('does not renew fresh tokens, expired tokens, removed devices or a different device', async () => {
    expect((await ping(tokenFor('tv', 1000))).body.credential_renewal).toBeUndefined();
    expect((await ping(tokenFor('tv', DEVICE_CREDENTIAL_TTL_MS + 1000))).statusCode).toBe(401);
    expect((await ping(tokenFor(), 'tv-other')).statusCode).toBe(403);
    harness.db.tables.commander_table_displays = harness.db.tables.commander_table_displays.filter(row => row.device_id !== renewDeviceId);
    const removed = await ping(tokenFor());
    expect(removed.statusCode).toBe(404);
    expect(removed.body.credential_renewal).toBeUndefined();
  });
  it('rechecks revocation after the registered heartbeat write before renewing', async () => {
    let revokedDuringWrite = false;
    const revokeNow = () => {
      if (revokedDuringWrite) return;
      revokedDuringWrite = true;
      harness.db.tables.commander_venue_settings.push({ venue_id: 12, desk_customization: { tc_config: { device_credential_version: 1 } } });
    };
    const from = harness.db.client.from;
    harness.db.client.from = name => {
      const builder = from(name);
      if (name === 'commander_table_displays') {
        const update = builder.update;
        builder.update = payload => {
          revokeNow();
          return update(payload);
        };
      }
      return builder;
    };
    const rpc = harness.db.client.rpc;
    harness.db.client.rpc = (fn, args) => {
      if (fn === 'fn_commander_display_heartbeat_telemetry') revokeNow();
      return rpc(fn, args);
    };
    const res = await ping(tokenFor());
    expect(revokedDuringWrite).toBe(true);
    expect(res.statusCode).toBe(200);
    expect(res.body.credential_renewal).toBeUndefined();
  });
  it('never turns an unbound room kiosk into a renewable TV identity', async () => {
    const token = signDeviceCredential({ kind: 'kiosk', venue_id: 12, pairing_id: 'unbound-kiosk', issued_at: Date.now() - DEVICE_CREDENTIAL_TTL_MS + 86400000 });
    const res = await ping(token);
    expect(res.body.credential_renewal).toBeUndefined();
  });
  it.each([{ device_credential_version: 1 }, { revoked_device_ids: { 'stable-pair-id': new Date().toISOString() } }])('does not renew revoked authority %j', async tc_config => {
    const token = tokenFor();
    harness.db.tables.commander_venue_settings.push({ venue_id: 12, desk_customization: { tc_config } });
    const res = await ping(token);
    expect(res.statusCode).toBe(401);
    expect(res.body.credential_renewal).toBeUndefined();
  });
});
