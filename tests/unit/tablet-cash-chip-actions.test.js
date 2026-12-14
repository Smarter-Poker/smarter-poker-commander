import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
const { default: action } = await import('../../pages/api/dealer/session-action');
const { signDeviceCredential } = await import('../../src/lib/commander/deviceCredential');

const STAFF = staffRow('dealer-chips', 42, 'dealer');
const SESSION_ID = '77777777-7777-4777-8777-777777777777';
const OCCUPANCY_ID = '88888888-8888-4888-8888-888888888888';
let db, headers, save;
const base = { action: 'cash_chip_update', table_number: 1, seat_number: 2, chip_count: 15000, expected_session_id: SESSION_ID, expected_chip_count: null };

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 202 })));
  db = harness.reset({ commander_staff: [STAFF], commander_venue_settings: [{ venue_id: 42, desk_customization: { tc_config: { device_credential_version: 1 } } }] });
  headers = await staffHeader(STAFF);
  save = vi.fn(async (args) => ({ data: {
    ok: true, session_id: args.p_expected_session_id, occupancy_id: args.p_expected_occupancy_id,
    player_name: 'Alex River', previous_chips: args.p_expected_chip_count, chip_count: args.p_chip_count,
    delta: null, last_chip_count_at: '2026-12-14T20:00:00Z',
  }, error: null }));
  db.rpcHandlers.commander_set_cash_chip_count = save;
});
afterEach(() => vi.unstubAllGlobals());

describe('cash chip update boundary', () => {
  it('passes the authenticated venue and exact expected session/count to the atomic save, then audits', async () => {
    const response = await call(action, { method: 'POST', headers, body: base });
    expect(response.statusCode).toBe(200);
    expect(save).toHaveBeenCalledWith({
      p_venue_id: 42, p_table_number: 1, p_seat_number: 2, p_chip_count: 15000,
      p_expected_session_id: SESSION_ID, p_expected_occupancy_id: null, p_expected_chip_count: null,
    });
    expect(response.body.data).toMatchObject({ action: 'cash_chip_update', chip_count: 15000, previous_chips: null });
    expect(db.tables.commander_audit_logs[0]).toMatchObject({ action: 'correct_cash_chip_count', metadata: { observational_only: true } });
    expect(db.rpcCalls.map(c => c.fn)).toEqual(['commander_set_cash_chip_count']);
  });

  it('uses an occupancy token for a desk seat and accepts a zero count', async () => {
    const response = await call(action, { method: 'POST', headers, body: { ...base, chip_count: 0, expected_session_id: null, expected_occupancy_id: OCCUPANCY_ID } });
    expect(response.statusCode).toBe(200);
    expect(save.mock.calls[0][0]).toMatchObject({ p_chip_count: 0, p_expected_session_id: null, p_expected_occupancy_id: OCCUPANCY_ID });
  });

  it('requires staff authorization even for a paired table tablet', async () => {
    const paired = signDeviceCredential({ kind: 'tablet', venue_id: 42, table_number: 1, version: 1 });
    for (const auth of [{}, { 'x-device-credential': paired }]) {
      const response = await call(action, { method: 'POST', headers: auth, body: base });
      expect(response.statusCode).toBe(401);
    }
    expect(save).not.toHaveBeenCalled();
  });

  it('rejects a caller-supplied venue outside the staff room', async () => {
    const response = await call(action, { method: 'POST', headers, body: { ...base, venue_id: 43 } });
    expect(response.statusCode).toBe(403);
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    { chip_count: -1 }, { chip_count: 0.5 }, { chip_count: 2000000001 }, { chip_count: true }, { chip_count: '' },
    { expected_session_id: null }, { expected_occupancy_id: OCCUPANCY_ID }, { expected_session_id: 'seat-1-2' },
    { expected_chip_count: undefined }, { expected_chip_count: -1 },
  ])('refuses malformed or unguarded edits before the RPC: %j', async (patch) => {
    const response = await call(action, { method: 'POST', headers, body: { ...base, ...patch } });
    expect(response.statusCode).toBe(400);
    expect(save).not.toHaveBeenCalled();
  });

  it.each(['STALE_PLAYER', 'CHIP_COUNT_CHANGED', 'TABLE_MODE_CHANGED'])('returns a visible conflict for %s and emits no success audit', async (code) => {
    save.mockResolvedValueOnce({ data: { ok: false, code }, error: null });
    const response = await call(action, { method: 'POST', headers, body: base });
    expect(response.statusCode).toBe(409);
    expect(response.body.code).toBe(code);
    expect(db.tables.commander_audit_logs || []).toEqual([]);
  });

  it('does not claim a saved count when persistence is unavailable', async () => {
    save.mockResolvedValueOnce({ data: null, error: { message: 'unavailable' } });
    const response = await call(action, { method: 'POST', headers, body: base });
    expect(response.statusCode).toBe(503);
    expect(response.body.code).toBe('CHIP_UPDATE_UNAVAILABLE');
    expect(db.tables.commander_audit_logs || []).toEqual([]);
  });
});
