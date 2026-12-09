/**
 * Runtime Schema-Aware Integration Tests for Core Commander API Routes (2026-12-02)
 *
 * Wires `createSchemaAwareSupabaseMock` (backed by the live PostgreSQL manifest
 * `scripts/ci/commander-schema-manifest.json`) directly into real exported API
 * route handlers so ANY runtime or dynamically-built phantom column immediately
 * throws PostgreSQL error `42703` in Vitest.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createSchemaAwareSupabaseMock } from '../helpers/schemaAwareSupabaseMock.js';

const { auditLogAction } = vi.hoisted(() => ({ auditLogAction: vi.fn(async () => null) }));
// Audit uses the vendored SDK client, not the route's mocked client. Keep the
// audit contract observable without letting a unit test call a remote RPC.
vi.mock('../../src/lib/commander/audit', async (importOriginal) => ({
  ...await importOriginal(),
  logAction: auditLogAction,
}));

let activeMock = null;
const mockStaff = {
  id: 'staff-1',
  user_id: 'owner-1',
  venue_id: 1996,
  role: 'owner',
  display_name: 'Audit Owner',
};

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => activeMock,
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async () => mockStaff),
  guardManager: vi.fn(async () => mockStaff),
  guardOwnerStaff: vi.fn(async () => mockStaff),
  guardWriteStaff: vi.fn(async () => mockStaff),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {} },
}));

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

afterEach(() => {
  const unexpectedFetch = globalThis.fetch;
  vi.unstubAllGlobals();
  expect(unexpectedFetch, 'schema-aware handler tests must not send external HTTP').not.toHaveBeenCalled();
});

describe('Schema-aware runtime validation of core Commander API handlers', () => {
  beforeEach(() => {
    auditLogAction.mockClear();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected external HTTP in handler test'); }));
    vi.resetModules();
  });

  it('pages/api/settings.js GET & PUT execute strictly against live manifest columns (zero 42703)', async () => {
    activeMock = createSchemaAwareSupabaseMock({
      onViolation: 'throw',
      fixtures: {
        commander_venue_settings: {
          venue_id: 1996,
          room_open: true,
          security_gate_enabled: false,
          auto_text_enabled: false,
        },
        poker_venues: {
          id: 1996,
          name: 'Test Poker Club',
          address: '100 Main St',
          city: 'Austin',
          state: 'TX',
          phone: '555-0100',
          website: 'https://example.com',
          hours: 'Daily 10am-2am',
          hours_weekday: '10am-2am',
          hours_weekend: '10am-4am',
          timezone: 'America/Chicago',
        },
      },
    });

    const { default: handler } = await import('../../pages/api/settings.js');

    const getRes = mockRes();
    await handler({ method: 'GET', headers: {}, query: {} }, getRes);
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.success).toBe(true);
    expect(getRes.body.data.venue_profile.hours_of_operation).toBe('Daily 10am-2am');
    expect(auditLogAction).not.toHaveBeenCalled();

    const putRes = mockRes();
    await handler(
      {
        method: 'PUT',
        headers: {},
        query: {},
        body: {
          room_open: true,
          venue_profile: { hours_of_operation: 'Daily 10am-2am', city: 'Austin' },
        },
      },
      putRes,
    );
    expect(putRes.statusCode).toBe(200);
    expect(putRes.body.success).toBe(true);
    expect(activeMock.recordedCalls.some((c) => c.table === 'poker_venues' && c.op === 'update')).toBe(true);
    expect(auditLogAction).toHaveBeenCalledTimes(1);
    expect(auditLogAction).toHaveBeenCalledWith(
      { action: 'update', category: 'settings' },
      expect.objectContaining({
        venueId: 1996, staffId: 'staff-1', targetType: 'commander_venue_settings', targetId: 1996,
        changes: { room_open: true, venue_profile: { hours_of_operation: 'Daily 10am-2am', city: 'Austin' } },
      }),
    );
  });

  it('pages/api/system-info.js GET executes strictly against live manifest columns (zero 42703)', async () => {
    activeMock = createSchemaAwareSupabaseMock({
      onViolation: 'throw',
      fixtures: {
        poker_venues: { id: 1996, name: 'Test Poker Club', city: 'Austin', state: 'TX' },
        commander_table_displays: [],
        commander_print_jobs: [],
        commander_system_log: [],
      },
    });

    const { default: handler } = await import('../../pages/api/system-info.js');
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(activeMock.recordedCalls.some((c) => c.table === 'poker_venues')).toBe(true);
  });

  it('pages/api/tables/venue/[venueId].js GET executes strictly against live manifest columns (zero 42703)', async () => {
    activeMock = createSchemaAwareSupabaseMock({
      onViolation: 'throw',
      fixtures: {
        commander_tables: [
          {
            id: 'tbl-1',
            venue_id: 1996,
            table_number: 1,
            table_name: 'Table 1',
            max_seats: 9,
            status: 'in_use',
            mode: 'cash',
          },
        ],
        commander_games: [],
        commander_seats: [],
        commander_table_sessions: [],
      },
    });

    const { default: handler } = await import('../../pages/api/tables/venue/[venueId].js');
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: { venueId: '1996' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(activeMock.recordedCalls.some((c) => c.table === 'commander_tables')).toBe(true);
  });

  it('pages/api/games/venue/[venueId].js GET executes strictly against live manifest columns (zero 42703)', async () => {
    activeMock = createSchemaAwareSupabaseMock({
      onViolation: 'throw',
      fixtures: {
        commander_games: [
          {
            id: 'game-1',
            venue_id: 1996,
            game_type: 'nlh',
            stakes: '1/3',
            status: 'running',
            max_players: 9,
            current_players: 7,
          },
        ],
        commander_tables: [],
        commander_waitlist: [],
      },
    });

    const { default: handler } = await import('../../pages/api/games/venue/[venueId].js');
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: { venueId: '1996' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(activeMock.recordedCalls.some((c) => c.table === 'commander_games')).toBe(true);
  });
});
