/**
 * Behavioral regression tests for pages/api/settings.js and pages/api/system-info.js
 * against a strict PostgREST column-validating mock for `poker_venues`.
 *
 * Reproduces the exact 2026-12-02 production outage (incident 62d6926b):
 * selecting or updating a column not installed on `poker_venues` (such as
 * `hours_of_operation` or `created_at`) raises PostgreSQL 42703 and turns
 * `/api/commander/settings` into HTTP 500, breaking the login-bridge probe.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { POKER_VENUES_COLUMNS } from './pokerVenuesSchema.law.test.js';

const mockState = {
  settingsRow: null,
  settingsError: null,
  venueRow: null,
  venueError: null,
  lastVenueUpdate: null,
  lastVenueSelect: null,
  staff: null,
};

function validatePokerVenuesColumns(selectStr, context) {
  if (!selectStr || selectStr.trim() === '*') return null;
  for (const raw of selectStr.split(',')) {
    const col = raw.trim();
    if (!col || col === '*' || col.includes('(')) continue;
    if (!POKER_VENUES_COLUMNS.has(col)) {
      return {
        code: '42703',
        message: `column poker_venues.${col} does not exist (${context})`,
      };
    }
  }
  return null;
}

function makeQuery(table) {
  let pendingUpdate = null;
  let pendingSelect = '*';

  const chain = {
    select(cols = '*') {
      pendingSelect = cols;
      if (table === 'poker_venues') {
        mockState.lastVenueSelect = cols;
      }
      return chain;
    },
    eq() {
      return chain;
    },
    in() {
      return chain;
    },
    order() {
      return chain;
    },
    limit() {
      return chain;
    },
    upsert(row) {
      mockState.settingsRow = { ...(mockState.settingsRow || {}), ...row };
      return chain;
    },
    update(patch) {
      pendingUpdate = patch;
      if (table === 'poker_venues') {
        mockState.lastVenueUpdate = patch;
      }
      return chain;
    },
    async maybeSingle() {
      if (table === 'commander_venue_settings') {
        return { data: mockState.settingsRow, error: mockState.settingsError };
      }
      if (table === 'poker_venues') {
        if (pendingUpdate) {
          for (const key of Object.keys(pendingUpdate)) {
            if (!POKER_VENUES_COLUMNS.has(key)) {
              return {
                data: null,
                error: { code: '42703', message: `column poker_venues.${key} does not exist (update)` },
              };
            }
          }
        }
        const colErr = validatePokerVenuesColumns(pendingSelect, pendingUpdate ? 'update-select' : 'select');
        if (colErr) return { data: null, error: colErr };
        if (mockState.venueError) return { data: null, error: mockState.venueError };
        const merged = pendingUpdate ? { ...(mockState.venueRow || {}), ...pendingUpdate } : mockState.venueRow;
        return { data: merged, error: null };
      }
      return { data: null, error: null };
    },
    then(resolve, reject) {
      // For head/list queries used by system-info.js
      return Promise.resolve({ data: [], count: 0, error: null }).then(resolve, reject);
    },
  };
  return chain;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => makeQuery(table),
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } });
      return null;
    }
    return mockState.staff;
  }),
  guardManager: vi.fn(async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } });
      return null;
    }
    return mockState.staff;
  }),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null, headersSent: false };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.headersSent = true; return res; };
  return res;
}

let settingsHandler;
let systemInfoHandler;

beforeEach(async () => {
  vi.resetModules();
  mockState.settingsRow = {
    venue_id: 1996,
    room_open: true,
    default_game_type: 'NLH',
    default_stakes: '1/3',
    desk_customization: { tc_config: { kiosk_exit_pin: '1234' } },
  };
  mockState.settingsError = null;
  mockState.venueRow = {
    id: 1996,
    name: 'Club JAQK',
    address: '100 Main St',
    city: 'Austin',
    state: 'TX',
    zip: '78701',
    phone: '(512) 555-0100',
    website: 'https://clubjaqk.com',
    timezone: 'America/Chicago',
    hours: null,
    hours_weekday: '10:00am - 2:00am',
    hours_weekend: '10:00am - 4:00am',
    commander_activated_at: '2026-08-01T12:00:00Z',
    registration_completed_at: null,
  };
  mockState.venueError = null;
  mockState.lastVenueUpdate = null;
  mockState.lastVenueSelect = null;
  mockState.staff = { id: 'staff-1', user_id: 'user-1', venue_id: 1996, role: 'owner' };

  settingsHandler = (await import('../../pages/api/settings.js')).default;
  systemInfoHandler = (await import('../../pages/api/system-info.js')).default;
});

describe('/api/commander/settings (pages/api/settings.js)', () => {
  it('GET succeeds with 200 against strict poker_venues schema, redacts kiosk_exit_pin, and hydrates hours', async () => {
    const res = mockRes();
    await settingsHandler({ method: 'GET', headers: {} }, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.has_kiosk_exit_pin).toBe(true);
    expect(res.body.data.desk_customization.tc_config.kiosk_exit_pin).toBeUndefined();
    expect(res.body.data.venue_profile.name).toBe('Club JAQK');
    expect(res.body.data.venue_profile.hours).toBe('10:00am - 2:00am');
    expect(res.body.data.venue_profile.hours_of_operation).toBe('10:00am - 2:00am');
    expect(mockState.lastVenueSelect).not.toContain('hours_of_operation');
  });

  it('GET returns 401 when staff authentication fails', async () => {
    mockState.staff = null;
    const res = mockRes();
    await settingsHandler({ method: 'GET', headers: {} }, res);
    expect(res.statusCode).toBe(401);
  });

  it('GET returns 500 when poker_venues reports a real DB error (never swallows venueErr)', async () => {
    mockState.venueError = { code: '08006', message: 'connection failure' };
    const res = mockRes();
    await settingsHandler({ method: 'GET', headers: {} }, res);
    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
  });

  it('PUT updates poker_venues.hours directly and maps legacy hours_of_operation without sending unknown columns', async () => {
    const res = mockRes();
    await settingsHandler(
      {
        method: 'PUT',
        headers: {},
        body: {
          venue_profile: {
            name: 'Club JAQK',
            hours_of_operation: 'Daily 11:00 AM - 3:00 AM',
          },
        },
      },
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockState.lastVenueUpdate).toEqual({
      name: 'Club JAQK',
      hours: 'Daily 11:00 AM - 3:00 AM',
    });
    expect(mockState.lastVenueUpdate).not.toHaveProperty('hours_of_operation');
    expect(res.body.data.venue_profile.hours).toBe('Daily 11:00 AM - 3:00 AM');
  });
});

describe('/api/commander/system-info (pages/api/system-info.js)', () => {
  it('GET succeeds with healthy database check against strict poker_venues schema (no created_at)', async () => {
    const res = mockRes();
    await systemInfoHandler({ method: 'GET', headers: {} }, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.health.database.status).toBe('healthy');
    expect(res.body.data.health.database.error).toBeNull();
    expect(res.body.data.venue).toEqual({
      id: 1996,
      name: 'Club JAQK',
      timezone: 'America/Chicago',
      state: 'TX',
      created_at: '2026-08-01T12:00:00Z',
    });
    expect(mockState.lastVenueSelect).not.toContain('created_at');
  });
});
