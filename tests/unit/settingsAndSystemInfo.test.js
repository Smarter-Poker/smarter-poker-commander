/**
 * Behavioral regression tests for:
 *   - pages/api/settings.js (GET/PUT + hours length validation + strict 42703 schema)
 *   - pages/api/system-info.js (GET + strict 42703 schema on poker_venues & commander_print_jobs)
 *   - pages/api/staff-session/verify.js (dedicated auth-only guarded endpoint)
 *   - pages/api/internal/login-bridge-probe.js (failed_checks in first 120 bytes of 500 JSON)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MANIFEST = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'scripts/ci/commander-schema-manifest.json'), 'utf8')
).tables;

const { auditLogAction } = vi.hoisted(() => ({ auditLogAction: vi.fn(async () => null) }));
// The audit writer owns a separate vendored SDK client. Mock that boundary,
// preserve its constants, and assert the audit payload along with the save.
vi.mock('../../src/lib/commander/audit', async (importOriginal) => ({
  ...await importOriginal(),
  logAction: auditLogAction,
}));

const smsMock = vi.hoisted(() => ({ configured: false, send: vi.fn() }));
vi.mock('../../src/lib/commander/sms', () => ({ isSmsConfigured: () => smsMock.configured, sendSMS: smsMock.send }));

const mockState = {
  settingsRow: null,
  settingsError: null,
  venueRow: null,
  venueError: null,
  printJobs: [],
  lastVenueUpdate: null,
  lastVenueSelect: null,
  lastPrintJobsSelect: null,
  tableQueries: [],
  staff: null,
};

function validateTableColumns(table, selectStr, context) {
  const cols = MANIFEST[table];
  if (!cols || !selectStr || selectStr.trim() === '*') return null;
  let depth = 0;
  let cur = '';
  const parts = [];
  for (const ch of selectStr) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());

  for (const raw of parts) {
    if (!raw || raw === '*' || raw.includes('(')) continue;
    const col = raw.includes(':') ? raw.split(':').pop().trim() : raw.trim();
    if (!cols[col]) {
      return {
        code: '42703',
        message: `column ${table}.${col} does not exist (${context})`,
      };
    }
  }
  return null;
}

function makeQuery(table) {
  mockState.tableQueries.push(table);
  let pendingUpdate = null;
  let pendingSelect = '*';

  const chain = {
    select(cols = '*') {
      pendingSelect = cols;
      if (table === 'poker_venues') mockState.lastVenueSelect = cols;
      if (table === 'commander_print_jobs') mockState.lastPrintJobsSelect = cols;
      return chain;
    },
    eq() { return chain; },
    in() { return chain; },
    order() { return chain; },
    limit() { return chain; },
    range() { return chain; },
    upsert(row) {
      mockState.settingsRow = { ...(mockState.settingsRow || {}), ...row };
      return chain;
    },
    update(patch) {
      pendingUpdate = patch;
      if (table === 'poker_venues') mockState.lastVenueUpdate = patch;
      return chain;
    },
    async maybeSingle() {
      if (table === 'commander_venue_settings') {
        const colErr = validateTableColumns(table, pendingSelect, 'select');
        if (colErr) return { data: null, error: colErr };
        return { data: mockState.settingsRow, error: mockState.settingsError };
      }
      if (table === 'poker_venues') {
        if (pendingUpdate) {
          for (const key of Object.keys(pendingUpdate)) {
            if (!MANIFEST.poker_venues[key]) {
              return {
                data: null,
                error: { code: '42703', message: `column poker_venues.${key} does not exist (update)` },
              };
            }
          }
        }
        const colErr = validateTableColumns(table, pendingSelect, pendingUpdate ? 'update-select' : 'select');
        if (colErr) return { data: null, error: colErr };
        if (mockState.venueError) return { data: null, error: mockState.venueError };
        const merged = pendingUpdate ? { ...(mockState.venueRow || {}), ...pendingUpdate } : mockState.venueRow;
        return { data: merged, error: null };
      }
      return { data: null, error: null };
    },
    then(resolve, reject) {
      const colErr = validateTableColumns(table, pendingSelect, 'list-select');
      if (colErr) {
        return Promise.resolve({ data: null, count: null, error: colErr }).then(resolve, reject);
      }
      if (table === 'commander_print_jobs') {
        return Promise.resolve({ data: mockState.printJobs, count: mockState.printJobs.length, error: null }).then(resolve, reject);
      }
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
let verifyHandler;

afterEach(() => {
  const unexpectedFetch = globalThis.fetch;
  vi.unstubAllGlobals();
  expect(unexpectedFetch, 'settings handler tests must not send external HTTP').not.toHaveBeenCalled();
});

beforeEach(async () => {
  auditLogAction.mockClear();
  smsMock.configured = false;
  smsMock.send.mockReset();
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected external HTTP in handler test'); }));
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
  mockState.printJobs = [
    { id: 'pj-1', status: 'printed', created_at: '2026-12-01T10:00:00Z', printed_at: '2026-12-01T10:00:05Z' },
  ];
  mockState.lastVenueUpdate = null;
  mockState.lastVenueSelect = null;
  mockState.lastPrintJobsSelect = null;
  mockState.tableQueries = [];
  mockState.staff = { id: 'staff-1', user_id: 'user-1', venue_id: 1996, role: 'owner' };

  settingsHandler = (await import('../../pages/api/settings.js')).default;
  systemInfoHandler = (await import('../../pages/api/system-info.js')).default;
  verifyHandler = (await import('../../pages/api/staff-session/verify.js')).default;
});

describe('/api/commander/settings (pages/api/settings.js)', () => {
  it('GET succeeds with 200 against strict live manifest, redacts kiosk_exit_pin, and hydrates hours', async () => {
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

  it('reports provider-neutral configuration and routes test SMS through the suppressed common sender', async () => {
    smsMock.configured = true;
    const settings = mockRes();
    await settingsHandler({ method: 'GET', headers: {} }, settings);
    expect(settings.body.data).toMatchObject({ sms_configured: true, sms_provider: 'prelude' });
    expect(settings.body.data).not.toHaveProperty('twilio_configured');
    smsMock.send.mockResolvedValue({ success: true, messageId: 'notify-test', status: 'sent' });
    const res = mockRes();
    await settingsHandler({ method: 'POST', headers: {}, body: { action: 'test_sms', phone: '5125550101' } }, res);
    expect(res.statusCode).toBe(200);
    expect(smsMock.send).toHaveBeenCalledWith('+15125550101', expect.any(String), { sb: expect.objectContaining({ from: expect.any(Function) }) });
    expect(res.body.data).toMatchObject({ message_id: 'notify-test', sms_provider: 'prelude' });
  });

  it('never claims test SMS success for an unknown provider acknowledgment', async () => {
    smsMock.configured = true;
    smsMock.send.mockResolvedValue({ success: false, status: 'unknown', reason: 'Provider Acknowledgment Unknown', retryable: false });
    const res = mockRes();
    await settingsHandler({ method: 'POST', headers: {}, body: { action: 'test_sms', phone: '5125550101' } }, res);
    expect(res.statusCode).toBe(502);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('Provider Acknowledgment Unknown');
    expect(smsMock.send).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ is_active: true, is_suppressed: false, canonical_venue_id: null }, true],
    [{ is_active: true, is_suppressed: true, canonical_venue_id: null }, false],
    [{ is_active: false }, false],
    [{ is_active: true, canonical_venue_id: 8 }, false],
    [{}, false],
  ])('publishes the public waitlist availability for the staff room %j', async (visibility, expected) => {
    Object.assign(mockState.venueRow, visibility);
    const res = mockRes();
    await settingsHandler({ method: 'GET', headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.venue_profile.public_waitlist_available).toBe(expected);
    expect(res.body.data.venue_profile).not.toHaveProperty('is_suppressed');
    expect(mockState.lastVenueSelect).toContain('canonical_venue_id');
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

  it('PUT updates poker_venues.hours directly, trims strings, and maps legacy hours_of_operation', async () => {
    const res = mockRes();
    await settingsHandler(
      {
        method: 'PUT',
        headers: {},
        body: {
          venue_profile: {
            name: '  Club JAQK  ',
            hours_of_operation: '  Daily 11:00 AM - 3:00 AM  ',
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
    expect(auditLogAction).toHaveBeenCalledTimes(1);
    expect(auditLogAction).toHaveBeenCalledWith(
      { action: 'update', category: 'settings' },
      expect.objectContaining({
        venueId: 1996, staffId: 'staff-1', targetType: 'commander_venue_settings', targetId: 1996,
        changes: { venue_profile: { name: '  Club JAQK  ', hours_of_operation: '  Daily 11:00 AM - 3:00 AM  ' } },
      }),
    );
  });

  it('PUT rejects overly long hours / hours_weekday / hours_weekend with 400 before hitting Postgres VARCHAR(50)', async () => {
    for (const badProfile of [
      { hours: 'x'.repeat(81) },
      { hours_of_operation: 'x'.repeat(81) },
      { hours_weekday: 'x'.repeat(51) },
      { hours_weekend: 'x'.repeat(51) },
    ]) {
      const res = mockRes();
      await settingsHandler({ method: 'PUT', headers: {}, body: { venue_profile: badProfile } }, res);
      expect(res.statusCode, JSON.stringify(badProfile)).toBe(400);
      expect(res.body.success).toBe(false);
    }
  });
});

describe('/api/commander/system-info (pages/api/system-info.js)', () => {
  it('GET succeeds with healthy database and print_queue against strict live manifest (no created_at or print_jobs.updated_at)', async () => {
    const res = mockRes();
    await systemInfoHandler({ method: 'GET', headers: {} }, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.health.database.status).toBe('healthy');
    expect(res.body.data.health.database.error).toBeNull();
    expect(res.body.data.health.print_queue.status).toBe('healthy');
    expect(res.body.data.print_queue.last_printed_at).toBe('2026-12-01T10:00:05Z');
    expect(res.body.data.venue).toEqual({
      id: 1996,
      name: 'Club JAQK',
      timezone: 'America/Chicago',
      state: 'TX',
      created_at: '2026-08-01T12:00:00Z',
    });
    expect(mockState.lastVenueSelect).not.toContain('created_at');
    expect(mockState.lastPrintJobsSelect).not.toContain('updated_at');
  });
});

describe('/api/commander/staff-session/verify (pages/api/staff-session/verify.js)', () => {
  it('rejects non-GET with 405 and unauthenticated requests with 401', async () => {
    const res405 = mockRes();
    await verifyHandler({ method: 'POST', headers: {} }, res405);
    expect(res405.statusCode).toBe(405);

    mockState.staff = null;
    const res401 = mockRes();
    await verifyHandler({ method: 'GET', headers: {} }, res401);
    expect(res401.statusCode).toBe(401);
  });

  it('returns 200 with Cache-Control: private, no-store and zero business table queries when staff is verified', async () => {
    const res = mockRes();
    await verifyHandler({ method: 'GET', headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.headers['Cache-Control']).toBe('private, no-store');
    expect(res.body).toEqual({
      success: true,
      data: { authenticated: true, venue_id: 1996, role: 'owner' },
    });
    expect(mockState.tableQueries).toEqual([]);
  });
});
