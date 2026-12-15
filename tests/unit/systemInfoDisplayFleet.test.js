/**
 * System Info must describe the same registered fleet as Displays. Pending
 * pairing records and expired/revoked tablets are not offline room hardware.
 * Exercise both real handlers against the same venue-scoped registry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: systemInfo } = await import('../../pages/api/system-info.js');
const { default: displayStatus } = await import('../../pages/api/displays/status.js');
const { DEVICE_CREDENTIAL_TTL_MS } = await import('../../src/lib/commander/deviceCredential');

const NOW = Date.parse('2026-12-14T23:45:00.000Z');
const VENUE = 12;
const MANAGER = staffRow('fleet-manager', VENUE, 'manager');
const recentHeartbeat = new Date(NOW - 1000).toISOString();
const issuedAt = NOW - 86_400_000;

function display(id, changes = {}) {
  return {
    id, device_id: id, device_name: id, device_type: 'tv', venue_id: VENUE,
    is_online: true, last_heartbeat: recentHeartbeat, config: {},
    ...changes,
  };
}

function tablet(id, { table = 2, version = 3, issued = issuedAt, ...changes } = {}) {
  return display(id, {
    device_type: 'tablet',
    device_id: `paired-${VENUE}-table-${table}-v${version}-${id}-${issued}`,
    ...changes,
  });
}

let db;
let unexpectedFetch;

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:1');
  unexpectedFetch = vi.fn(async () => { throw new Error('Fleet reads must not send external HTTP'); });
  vi.stubGlobal('fetch', unexpectedFetch);
  db = harness.reset({
    commander_staff: [MANAGER],
    poker_venues: [{ id: VENUE, name: 'Fixture Room' }],
    commander_venue_settings: [{
      venue_id: VENUE,
      desk_customization: { tc_config: {
        device_credential_version: 3,
        revoked_table_versions: { 4: NOW - 3_600_000 },
        revoked_device_ids: { 'tablet-revoked': new Date(NOW - 60_000).toISOString() },
      } },
    }],
    commander_table_displays: [],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(unexpectedFetch).not.toHaveBeenCalled();
  expect(db.writes, 'diagnostics must not mutate the fleet').toEqual([]);
});

async function fleetResponses() {
  const headers = await staffHeader(MANAGER);
  const info = await call(systemInfo, { headers, query: { venue_id: '99' } });
  const status = await call(displayStatus, { headers });
  expect(info.statusCode).toBe(200);
  expect(status.statusCode).toBe(200);
  return { info: info.body.data, status: status.body.data };
}

describe('System Info registered display fleet', () => {
  it('excludes pairing beacons, pending sheets and expired or revoked tablets with the canonical status rules', async () => {
    db.tables.commander_table_displays = [
      display('tv-active'),
      display('tv-offline', { is_online: false }),
      tablet('tablet-active'),
      display('pending-type', { device_type: 'tv_pending' }),
      display('pending-id', { device_id: 'tv-pair-ABCDEF' }),
      display('invite-type', { device_type: 'tv_invite' }),
      display('invite-id', { device_id: 'tv-inv-abcdef1234567890' }),
      tablet('pending-sheet', { config: { pairing_pending: true } }),
      tablet('tablet-expired', { issued: NOW - DEVICE_CREDENTIAL_TTL_MS }),
      tablet('tablet-no-issue', { issued: 0 }),
      tablet('tablet-old-version', { version: 2 }),
      tablet('tablet-old-table', { table: 4 }),
      tablet('tablet-revoked'),
      display('other-venue', { venue_id: 99 }),
    ];

    const { info, status } = await fleetResponses();
    const expectedNames = ['tablet-active', 'tv-active', 'tv-offline'];
    expect(status.map(d => d.device_name).sort()).toEqual(expectedNames);
    expect(info.displays.devices.map(d => d.device_name).sort()).toEqual(expectedNames);
    expect(info.displays).toMatchObject({ total: 3, online: 2, offline: 1 });
    expect(info.health.displays).toMatchObject({ status: 'warning', detail: '2/3 Online' });
    for (const device of info.displays.devices) {
      expect(Object.keys(device).sort()).toEqual(['device_name', 'device_type', 'id', 'last_heartbeat', 'online', 'table_number']);
    }
  });

  it('requires an online flag and a heartbeat newer than two minutes, matching the Displays page', async () => {
    db.tables.commander_table_displays = [
      display('fresh'),
      display('just-fresh', { last_heartbeat: new Date(NOW - 119_999).toISOString() }),
      display('at-cutoff', { last_heartbeat: new Date(NOW - 120_000).toISOString() }),
      display('stale', { last_heartbeat: new Date(NOW - 120_001).toISOString() }),
      display('flag-false', { is_online: false }),
      display('flag-null', { is_online: null }),
      display('heartbeat-missing', { last_heartbeat: null }),
      display('heartbeat-invalid', { last_heartbeat: 'invalid' }),
    ];

    const { info, status } = await fleetResponses();
    const onlineByName = rows => Object.fromEntries(rows.map(d => [d.device_name, d.online ?? d.is_online]));
    expect(onlineByName(info.displays.devices)).toEqual(onlineByName(status));
    expect(info.displays).toMatchObject({ total: 8, online: 2, offline: 6 });
  });

  it('retains every registered display across snapshot pages while excluding internal records', async () => {
    db.tables.commander_table_displays = [
      ...Array.from({ length: 505 }, (_, n) => display(`screen-${String(n).padStart(3, '0')}`, {
        is_online: n < 500,
      })),
      display('pending-last-page', { config: { pairing_pending: true } }),
      display('other-venue', { venue_id: 99 }),
    ];
    const result = await call(systemInfo, { headers: await staffHeader(MANAGER) });
    expect(result.statusCode).toBe(200);
    expect(result.body.data.displays).toMatchObject({ total: 505, online: 500, offline: 5 });
    expect(result.body.data.displays.devices).toHaveLength(505);
    expect(result.body.data.health.displays.detail).toBe('500/505 Online');
  });

  it('keeps the canonical general-fleet fallback when revocation metadata is unavailable', async () => {
    db.tables.commander_table_displays = [
      display('tv-active'),
      tablet('tablet-unverified', { version: 2 }),
      tablet('tablet-expired', { issued: NOW - DEVICE_CREDENTIAL_TTL_MS }),
      display('pending-sheet', { config: { pairing_pending: true } }),
    ];
    db.failTables.commander_venue_settings = true;
    const { info, status } = await fleetResponses();
    expect(status.map(d => d.device_name).sort()).toEqual(['tablet-unverified', 'tv-active']);
    expect(info.displays.devices.map(d => d.device_name).sort()).toEqual(['tablet-unverified', 'tv-active']);
    expect(info.displays).toMatchObject({ total: 2, online: 2, offline: 0 });
  });
});
