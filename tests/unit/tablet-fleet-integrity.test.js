import { matchesFleetPowerPayload } from '../../src/lib/commander/tabletBroadcastClient';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { deskPatch, installDeskPatch } from './helpers/cmdRpcHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn() }));

const { default: deviceToken } = await import('../../pages/api/dealer/device-token');
const manager = staffRow('11111111-1111-4111-8111-111111111111', 42, 'manager');
const broadcast = vi.fn(async () => ({ ok: true }));
let db;
let headers;
const tc = () => db.tables.commander_venue_settings[0].desk_customization.tc_config;
const send = (method, body, query) => call(deviceToken, { headers, method, body, query });
const dim = (table_numbers) => send('POST', { action: 'fleet_power_mode', mode: 'dim', idle_only: true, table_numbers });

beforeEach(async () => {
  vi.stubGlobal('fetch', broadcast.mockClear());
  db = installDeskPatch(harness.reset({
    commander_staff: [manager],
    commander_venue_settings: [{
      venue_id: 42, updated_at: new Date().toISOString(),
      desk_customization: { tc_config: { device_credential_version: 2 } },
    }],
    commander_tables: [
      { id: 10, venue_id: 42, table_number: 1, status: 'in_use' },
      { id: 20, venue_id: 42, table_number: 2, status: 'available' },
      { id: 30, venue_id: 42, table_number: 3, status: 'available' },
      { id: 40, venue_id: 42, table_number: 4, status: 'available' },
    ],
    commander_games: [{ table_id: 20, venue_id: 42, status: 'running' }],
    commander_table_displays: [],
  }));
  headers = await staffHeader(manager);
});

afterEach(() => vi.unstubAllGlobals());

it.each([
  { device_id: ' ', table_number: 1 },
  { device_id: null },
  { table_number: ' ' },
  { table_number: true },
  { table_number: [1] },
  { device_id: 'paired-42-table-2-v2-pair1234-12345', table_number: 1 },
  { deviceId: 'pair1234' },
])('never broadens an invalid unpair request %j', async (body) => {
  expect((await send('DELETE', body)).statusCode).toBe(400);
  expect(db.writes).toHaveLength(0);
  expect(broadcast).not.toHaveBeenCalled();
});

it('rejects ambiguous assignment and unpair targets before touching any pairing', async () => {
  expect((await send('PATCH', { action: 'reassign', device_id: '', from_table: 1, to_table: 2 })).statusCode).toBe(400);
  expect((await send('DELETE', { table_number: 1 }, { table_number: '2' })).statusCode).toBe(400);
  expect(db.writes).toHaveLength(0);
});

it('preserves new pairings and pending QR codes created after the table revocation cutoff', async () => {
  const pair = (id, issued) => ({
    id, venue_id: 42, table_number: 1, device_type: 'tablet',
    device_id: 'paired-42-table-1-v2-pair' + id + '-' + issued,
    pairing_id: 'pair' + id, issued_at: new Date(issued).toISOString(),
  });
  const old = pair(1, Date.now() - 10000);
  tc().paired_devices = [old];
  db.tables.commander_table_displays.push(old);
  db.rpcHandlers.fn_commander_desk_patch = (args) => {
    const data = deskPatch(db, args);
    if (args.p_path[1] === 'revoked_table_versions') {
      const next = pair(2, args.p_value[1] + 1);
      tc().paired_devices.push(next);
      db.tables.commander_table_displays.push(next, { ...pair(3, args.p_value[1] + 2), config: { pairing_pending: true } });
    }
    return { data, error: null };
  };
  expect((await send('DELETE', { table_number: 1 })).statusCode).toBe(200);
  expect(tc().paired_devices.map(d => d.id)).toEqual([2]);
  expect(db.tables.commander_table_displays.map(d => d.id)).toEqual([2, 3]);
});

it('recomputes idle tables against active games and narrows the original selection', async () => {
  const result = await dim([1, 2, 3, 99]);
  expect(result.body.data).toMatchObject({ count: 1, table_numbers: [3] });
  expect(tc().fleet_power_mode.table_numbers).toEqual([3]);
  expect(JSON.parse(broadcast.mock.calls[0][1].body).messages[0].payload.table_numbers).toEqual([3]);
  broadcast.mockClear();
  expect((await dim([1, 2])).body.data).toMatchObject({ count: 0, table_numbers: [] });
  expect(broadcast).not.toHaveBeenCalled();
});

it('does not report or broadcast power commands rejected by storage', async () => {
  db.rpcHandlers.fn_commander_desk_patch = () => ({ error: { message: 'write failed' } });
  const result = await dim([3]);
  expect(result.statusCode).toBe(500);
  expect(result.body.success).toBe(false);
  expect(broadcast).not.toHaveBeenCalled();
});

it('delivers every selected idle table without exceeding the broadcast payload limit', async () => {
  const tables = Array.from({ length: 80 }, (_, n) => n + 1);
  db.tables.commander_tables = tables.map(n => ({ id: n + 100, venue_id: 42, table_number: n, status: 'available' }));
  expect((await dim(tables)).body.data).toMatchObject({ count: 80, table_numbers: tables });
  const batches = broadcast.mock.calls.map(([, options]) => JSON.parse(options.body).messages[0].payload.table_numbers);
  expect(batches.every(batch => batch.length <= 64)).toBe(true);
  expect(batches.flat()).toEqual(tables);
});

it('merges concurrent pairing registrations without dropping either device', async () => {
  let conflict = true;
  db.rpcHandlers.fn_commander_desk_patch = (args) => {
    if (conflict && args.p_path[1] === 'paired_devices') {
      conflict = false;
      deskPatch(db, { ...args, p_value: [{ pairing_id: 'otherpair', table_number: 2 }] });
    }
    return { data: deskPatch(db, args), error: null };
  };
  const result = await send('POST', { kind: 'tablet', table_number: 1 });
  expect(result.statusCode).toBe(200);
  expect(tc().paired_devices.map(d => d.pairing_id)).toEqual([result.body.data.pairing_id, 'otherpair']);
});

it('keeps live devices visible after hundreds of unredeemed pairing codes', async () => {
  const from = db.client.from;
  db.client.from = name => {
    const builder = from(name);
    const order = builder.order;
    // PostgreSQL DESC defaults to NULLS FIRST, unlike the memory test adapter.
    builder.order = (key, options) => order(key, { nullsFirst: options.ascending === false, ...options });
    return builder;
  };
  const now = Date.now();
  const display = { device_type: 'tablet', venue_id: 42, is_online: true, last_heartbeat: new Date(now).toISOString() };
  db.tables.commander_table_displays = [
    ...Array.from({ length: 501 }, (_, n) => ({
      ...display, device_id: 'pending' + n, last_heartbeat: null, config: { pairing_pending: true },
    })),
    { ...display, device_id: 'paired-42-table-1-v2-livepair-' + now, config: {} },
  ];
  expect((await send('GET')).body.data.devices).toMatchObject([{ pairing_id: 'livepair', is_online: true }]);
});

it('rejects a mistyped action instead of pairing a tablet and never widens an invalid device ping', async () => {
  expect((await send('POST', { action: 'heartbeet', table_number: 1 })).statusCode).toBe(400);
  expect((await send('PATCH', { action: 'ping', device_id: '  ', table_number: 1 })).statusCode).toBe(400);
  expect(db.writes).toHaveLength(0);
  expect(broadcast).not.toHaveBeenCalled();
});

it('keeps fleet controls bound to the club shown when the manager started the operation', async () => {
  for (const [method, body] of [
    ['DELETE', {unpair_all: true}], ['DELETE', {table_number: 1}],
    ['PATCH', {action: 'ping', table_number: 1}], ['PATCH', {action: 'reassign', from_table: 1, to_table: 2}],
  ]) {
    expect((await send(method, {...body, venue_id: 25})).statusCode).toBe(403);
  }
  expect((await send('DELETE', {unpair_all: true, venue_id: 42, table_number: 1})).statusCode).toBe(400);
  expect((await dim([])).body.data).toMatchObject({count: 0, table_numbers: []});
  expect(db.writes).toHaveLength(0);
  expect(broadcast).not.toHaveBeenCalled();
  expect((await send('DELETE', {unpair_all: true, venue_id: 42})).body.data).toMatchObject({unpaired:true});
});

it('never promotes an empty or malformed power broadcast to a venue-wide dim', () => {
  for (const table_numbers of [[], '3', {}, [false], [[3]]]) {
    expect(matchesFleetPowerPayload({mode:'dim', table_numbers}, 3)).toBe(false);
  }
  expect(matchesFleetPowerPayload({mode:'wake', table_numbers:null}, 3)).toBe(true);
});

it('confirms a tablet health digest only when the audit writer returns a receipt', async () => {
  const { logAction } = await import('../../src/lib/commander/audit');
  const digest = { action: 'send_health_digest', venue_id: 42, summary: 'One Tablet Ready' };
  for (const result of [null, undefined]) {
    logAction.mockResolvedValueOnce(result);
    const refusal = await send('POST', digest);
    expect(refusal.statusCode).toBe(503);
    expect(refusal.body.success).toBe(false);
  }
  logAction.mockRejectedValueOnce(new Error('offline'));
  expect((await send('POST', digest)).statusCode).toBe(503);
  logAction.mockResolvedValueOnce('33333333-3333-4333-8333-333333333333');
  expect((await send('POST', digest)).body).toMatchObject({ success: true, data: { recorded: true } });
  expect((await send('POST', { ...digest, venue_id: 99 })).statusCode).toBe(403);
});
