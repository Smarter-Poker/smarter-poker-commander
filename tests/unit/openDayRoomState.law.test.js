/**
 * A closed room stays closed in the Open Day preflight (2026-12-09).
 *
 * Open Day saves both room_open and an older nested room_status alias. Close
 * Day, Force Close, owner reopen and the room toggle update room_open only.
 * The preflight used to ignore false and report the stale alias as open.
 * Exercise the actual handlers against schema-checked, isolated fake rows;
 * no production session, database or HTTP request participates in this test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSchemaAwareSupabaseMock } from '../helpers/schemaAwareSupabaseMock.js';
import { deskPatch, openDay as openDayRpc } from './helpers/cmdRpcHarness';
import { isDayClosedForWrites } from '../../src/lib/commander/closedDayGuard';

const boundary = vi.hoisted(() => ({
  client: null,
  staff: null,
  logAction: vi.fn(async () => null),
  logAudit: vi.fn(async () => null),
}));

// The close also tells tablets and TVs their dealers are free; no HTTP in a unit test.
vi.mock('../../src/lib/commander/dealerRotationSync', () => ({ broadcastDealerRotationSync: vi.fn(async () => undefined) }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => boundary.client }));
vi.mock('../../src/lib/commander/auth', () => {
  const staffGuard = async (_req, res) => {
    if (boundary.staff) return boundary.staff;
    res.status(401).json({ success: false, error: 'Authentication Required' });
    return null;
  };
  return {
    guardStaff: staffGuard,
    guardWriteStaff: staffGuard,
    guardManager: staffGuard,
    verifyPin: vi.fn(async () => null),
    verifyManagerSession: vi.fn(async () => null),
  };
});
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 4 }),
  fetchVenueTimeZone: async () => 'America/Chicago',
}));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: boundary.logAction,
  logAudit: boundary.logAudit,
  AuditActions: {},
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const VENUE_ID = 42;
// 02:30 in Chicago, before the 04:00 business-day rollover.
const NOW = '2026-12-09T08:30:00.000Z';
const BUSINESS_DATE = '2026-12-08';
const OWNER = {
  id: '00000000-0000-4000-8000-000000000042',
  venue_id: VENUE_ID,
  role: 'owner',
  display_name: 'Fixture Owner',
};
const OPENING_RECORD = {
  opened_at: '2026-12-08T17:00:00.000Z',
  business_date: BUSINESS_DATE,
  opening_bank: 1234.56,
  opened_by: OWNER.id,
};

let store;
let openDay;
let closeDay;
let externalFetch;

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; this.headersSent = true; return this; },
  };
}

function matchesFilters(row, filters) {
  return filters.every(({ op, col, val }) => {
    if (op === 'eq') return String(row[col]) === String(val);
    throw new Error(`Unimplemented fixture filter: ${op}`);
  });
}

function database() {
  return createSchemaAwareSupabaseMock({
    // desk_customization keys are written through fn_commander_desk_patch since
    // 2026-12-10 (lane CMD-RPC); the stand-in patches the stored row.
    rpcHandlers: {
      fn_commander_open_day: (args) => {
        if (store.openingError) return { data: null, error: store.openingError };
        const db = { tables: { commander_venue_settings: store.settings ? [store.settings] : [] } };
        const data = openDayRpc(db, args);
        store.settings = db.tables.commander_venue_settings[0];
        if (store.afterCommitChange) Object.assign(store.settings.desk_customization.tc_config.last_open_day, store.afterCommitChange);
        if (store.openingReplyLost === 'throw') throw new Error('Fixture Opening Reply Lost');
        if (store.openingReplyLost) return { data: null, error: { code: '', message: 'Fixture Opening Reply Lost' } };
        return { data, error: null };
      },
      fn_commander_desk_patch: (args) => {
        store.settings = store.settings || { venue_id: VENUE_ID };
        const data = deskPatch({ tables: { commander_venue_settings: [store.settings] } }, args);
        return { data, error: null };
      },
    },
    fixtures: {
      commander_room_presets: () => ({ data: store.preset || null, error: null }),
      commander_tables: () => {
        if (store.presetTransportError) throw new Error('Fixture Preset Connection Lost');
        return { data: [], error: null };
      },
      commander_venue_settings: (query) => {
        if (query.op === 'upsert') {
          expect(query.payload.venue_id).toBe(VENUE_ID);
          store.settings = { ...store.settings, ...structuredClone(query.payload) };
        } else {
          expect(query.op).toBe('select');
          expect(query.filters).toContainEqual({ op: 'eq', col: 'venue_id', val: VENUE_ID });
          if (store.settingsReadError) return { data: null, error: store.settingsReadError };
        }
        return { data: structuredClone(store.settings), error: null };
      },
      commander_day_closes: (query) => {
        if (query.op === 'upsert') {
          expect(query.payload.venue_id).toBe(VENUE_ID);
          const saved = { id: 'fixture-close', ...structuredClone(query.payload) };
          store.closes = [
            ...store.closes.filter((row) => row.close_date !== saved.close_date),
            saved,
          ];
          return { data: saved, error: null };
        }
        expect(query.op).toBe('select');
        let rows = store.closes.filter((row) => matchesFilters(row, query.filters));
        if (query.orders.length) rows.sort((a, b) => b.close_date.localeCompare(a.close_date));
        if (query.limitCount !== null) rows = rows.slice(0, query.limitCount);
        return {
          data: structuredClone(query.maybeSingle || query.single ? rows[0] ?? null : rows),
          error: null,
        };
      },
    },
  });
}

async function preflight(query = {}) {
  const before = structuredClone(store);
  const callIndex = boundary.client.recordedCalls.length;
  const auditCount = boundary.logAction.mock.calls.length + boundary.logAudit.mock.calls.length;
  const res = mockRes();
  await openDay({ method: 'GET', headers: {}, query }, res);

  expect(store).toEqual(before);
  expect(boundary.client.recordedCalls.slice(callIndex).every((call) => call.op === 'select')).toBe(true);
  expect(boundary.logAction.mock.calls.length + boundary.logAudit.mock.calls.length).toBe(auditCount);
  expect(res.headers['Cache-Control']).toBe('private, no-store');
  return res;
}

function expectStatus(res, open) {
  expect(res.statusCode).toBe(200);
  expect(res.body).toMatchObject({
    success: true,
    data: { room_open: open, room_status: open ? 'open' : 'closed' },
  });
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  externalFetch = vi.fn(async () => { throw new Error('Unexpected external HTTP in room-state test'); });
  vi.stubGlobal('fetch', externalFetch);
  boundary.staff = { ...OWNER };
  store = {
    settings: {
      venue_id: VENUE_ID,
      room_open: false,
      desk_customization: {
        headerColor: '#1981EC',
        tc_config: {
          room_status: 'open',
          last_open_day: { ...OPENING_RECORD },
          vault_state: { cash: 8000 },
          player_boxes: [{ id: 'fixture-box', balance: 750 }],
          jackpot_pools: { high_hand: 250 },
        },
      },
    },
    closes: [{ id: 'previous-close', venue_id: VENUE_ID, close_date: '2026-12-07', totals: { net_drop: 27 } }],
  };
  boundary.client = database();
  openDay = (await import('../../pages/api/open-day.js')).default;
  closeDay = (await import('../../pages/api/close-day.js')).default;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  expect(externalFetch).not.toHaveBeenCalled();
});

// Legacy top-level aliases are returned fixture shapes, not new schema columns.
const ALIASES = [
  ['top-level status', (status) => ({ room_status: status })],
  ['Table Captain status', (status) => ({ desk_customization: { tc_config: { room_status: status } } })],
  ['nested settings status', (status) => ({ settings: { room_status: status } })],
];

describe('Open Day honors the stored room boolean', () => {
  it.each(ALIASES)('a closed boolean overrides stale %s', async (_name, alias) => {
    store.settings = { venue_id: VENUE_ID, room_open: false, ...alias('open') };
    expectStatus(await preflight(), false);
  });

  it.each(ALIASES)('an open boolean overrides stale %s', async (_name, alias) => {
    store.settings = { venue_id: VENUE_ID, room_open: true, ...alias('closed') };
    expectStatus(await preflight(), true);
  });

  it('preserves the opening bank, opening history, business date and financial configuration while closed', async () => {
    const res = await preflight();
    expectStatus(res, false);
    expect(res.body.data).toMatchObject({
      business_date: BUSINESS_DATE,
      time_zone: 'America/Chicago',
      already_opened_today: true,
      last_open_day: OPENING_RECORD,
      opening_bank_status: { recorded: true, amount: 1234.56, status: 'recorded', previous_close_date: '2026-12-07' },
      jackpot_pools: { high_hand: 250 },
    });
  });
});

describe('legacy rows without an authoritative boolean', () => {
  it.each(ALIASES)('retains %s fallback when room_open is null', async (_name, alias) => {
    store.settings = { venue_id: VENUE_ID, room_open: null, ...alias(' OPEN ') };
    expectStatus(await preflight(), true);
  });

  it.each(ALIASES)('retains %s fallback when room_open is absent', async (_name, alias) => {
    store.settings = { venue_id: VENUE_ID, ...alias(' OPEN ') };
    expectStatus(await preflight(), true);
  });

  it('retains alias precedence and skips empty aliases', async () => {
    store.settings = {
      venue_id: VENUE_ID,
      room_open: null,
      room_status: ' ',
      desk_customization: { tc_config: { room_status: ' CLOSED ' } },
      settings: { room_status: 'open' },
    };
    expectStatus(await preflight(), false);
    store.settings.room_status = ' OPEN ';
    expectStatus(await preflight(), true);
  });

  it.each([
    ['no settings row', null],
    ['null boolean and no aliases', { venue_id: VENUE_ID, room_open: null }],
    ['absent boolean and no aliases', { venue_id: VENUE_ID }],
  ])('defaults closed for %s', async (_name, row) => {
    store.settings = row;
    expectStatus(await preflight(), false);
  });
});

describe('actual open, close and owner-reopen handlers agree', () => {
  it.each([null, { venue_id: VENUE_ID, room_open: null }])('first opening commits through one owning transaction: %s', async (settings) => {
    store.settings = structuredClone(settings);
    const opened = mockRes();
    await openDay({ method: 'POST', headers: {}, body: { opening_bank: 1250 } }, opened);
    expect(opened.statusCode).toBe(200);
    expect(store.settings.room_open).toBe(true);
    expect(store.settings.desk_customization.tc_config.last_open_day).toMatchObject({
      opening_bank: 1250, opened_at: NOW, business_date: BUSINESS_DATE,
    });
    expectStatus(await preflight(), true);
    expect(boundary.client.recordedCalls.filter((call) => call.op === 'rpc').map((call) => call.fnName)).toEqual(['fn_commander_open_day']);
    expect(boundary.client.recordedCalls.filter((call) => call.op !== 'rpc' && call.op !== 'select')).toEqual([]);
  });

  it('a rejected opening transaction cannot launch a selected preset or report success', async () => {
    store.preset = { id: 'fixture-preset', name: 'Fixture Preset', tables: { tables: [{ count: 1 }], tournaments: [], promotions: [] } };
    store.openingError = { code: '23514', message: 'Opening Transaction Refused' };
    const before = structuredClone(store.settings);
    const res = mockRes();
    await openDay({ method: 'POST', headers: {}, body: { opening_bank: 1250, preset_id: 'fixture-preset' } }, res);
    expect(res.statusCode).toBe(500);
    expect(res.body.error.outcome).toBe('rolled_back');
    expect(store.settings).toEqual(before);
    expect(boundary.client.recordedCalls.filter((call) => call.table === 'commander_tables' || call.op === 'insert')).toEqual([]);
    expect(boundary.logAction).not.toHaveBeenCalled();
    expect(boundary.client.recordedCalls.filter((call) => call.table === 'commander_venue_settings')).toEqual([]);
  });

  it.each(['return', 'throw'])('a committed opening with lost RPC reply (%s) is confirmed by one scoped readback', async (mode) => {
    store.openingReplyLost = mode;
    store.preset = { id: 'fixture-preset', name: 'Fixture Preset', tables: { tables: [{ count: 1 }], tournaments: [], promotions: [] } };
    const res = mockRes();
    await openDay({ method: 'POST', headers: {}, body: { opening_bank: 1250, preset_id: 'fixture-preset' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.summary.room_open).toBe(true);
    expect(store.settings.desk_customization.tc_config.last_open_day.operation_id).toMatch(/^[0-9a-f-]{36}$/);
    const calls = boundary.client.recordedCalls;
    expect(calls.filter((call) => call.op === 'rpc').map((call) => call.fnName)).toEqual(['fn_commander_open_day']);
    expect(calls.filter((call) => call.table === 'commander_venue_settings')).toHaveLength(1);
    expect(calls.filter((call) => call.table === 'commander_tables')).toHaveLength(1);
    expect(calls.findIndex((call) => call.table === 'commander_tables')).toBeGreaterThan(calls.findIndex((call) => call.table === 'commander_venue_settings'));
  });

  it.each(['not_committed', 'different_intent', 'changed_bank', 'readback_error'])('an ambiguous opening (%s) cannot launch a preset or be blindly retried', async (scenario) => {
    store.preset = { id: 'fixture-preset', name: 'Fixture Preset', tables: { tables: [{ count: 1 }], tournaments: [], promotions: [] } };
    if (scenario === 'not_committed') store.openingError = { code: '', message: 'Fixture Connection Lost' };
    else store.openingReplyLost = 'return';
    if (scenario === 'different_intent') store.afterCommitChange = { operation_id: 'different-opening' };
    if (scenario === 'changed_bank') store.afterCommitChange = { opening_bank: 9000 };
    if (scenario === 'readback_error') store.settingsReadError = { code: '', message: 'Fixture Readback Lost' };
    const res = mockRes();
    await openDay({ method: 'POST', headers: {}, body: { opening_bank: 1250, preset_id: 'fixture-preset' } }, res);
    expect(res.statusCode).toBe(503);
    expect(res.body.error).toMatchObject({ code: 'OPEN_DAY_OUTCOME_UNCONFIRMED', outcome: 'unconfirmed' });
    const calls = boundary.client.recordedCalls;
    expect(calls.filter((call) => call.op === 'rpc').map((call) => call.fnName)).toEqual(['fn_commander_open_day']);
    expect(calls.filter((call) => call.table === 'commander_venue_settings')).toHaveLength(1);
    expect(calls.filter((call) => call.table === 'commander_tables' || call.op === 'insert')).toEqual([]);
    expect(boundary.logAction).not.toHaveBeenCalled();
  });

  it('a preset transport failure preserves the committed opening and reports unconfirmed launch', async () => {
    store.preset = { id: 'fixture-preset', name: 'Fixture Preset', tables: { tables: [{ count: 1 }], tournaments: [], promotions: [] } };
    store.presetTransportError = true;
    const res = mockRes();
    await openDay({ method: 'POST', headers: {}, body: { opening_bank: 1250, preset_id: 'fixture-preset' } }, res);
    expect(res.statusCode).toBe(200);
    expect(store.settings.room_open).toBe(true);
    expect(res.body.data.summary).toMatchObject({ room_open: true, games_opened: null, preset_application_unconfirmed: true });
    expect(res.body.data.summary.warnings).toEqual(['Room Opened. Preset Launch Could Not Be Confirmed. Check Tables And Events Before Launching It Again.']);
    const writes = boundary.client.recordedCalls.filter((call) => call.op === 'rpc');
    expect(writes.map((call) => call.fnName)).toEqual(['fn_commander_open_day']);
  });

  it.each(['close_day', 'force_close'])('reads closed after %s leaves an older open alias', async (action) => {
    const priorCloses = structuredClone(store.closes);
    const opened = mockRes();
    await openDay({ method: 'POST', headers: {}, body: { opening_bank: 1234.56 } }, opened);
    expect(opened.statusCode).toBe(200);
    expect(opened.body.data.summary).toMatchObject({ room_open: true, room_status: 'open' });
    expectStatus(await preflight(), true);
    const openedDesk = structuredClone(store.settings.desk_customization);

    const closed = mockRes();
    await closeDay({
      method: 'POST', headers: {},
      // R5 Close Day requires counted_cash when opening_bank (1234.56) produces expected cash > 0.
      body: { action, counted_cash: 1234.56, totals: { net_drop: 71.23 }, report_snapshot: { fixture: 'preserve-me' } },
    }, closed);
    expect(closed.statusCode).toBe(200);
    expect(closed.body).toMatchObject({ success: true, data: { room_open: false } });
    expect(store.settings.room_open).toBe(false);
    // The correction must not replace the financial JSON to synchronize a redundant alias.
    expect(store.settings.desk_customization).toEqual(openedDesk);
    expect(store.settings.desk_customization.tc_config.room_status).toBe('open');
    expectStatus(await preflight(), false);
    expect(store.closes.filter((row) => row.id === 'previous-close')).toEqual(priorCloses);

    if (action === 'close_day') {
      const close = store.closes.find((row) => row.close_date === BUSINESS_DATE);
      expect(close).toMatchObject({
        venue_id: VENUE_ID,
        closed_by: OWNER.id,
        totals: { net_drop: 71.23 },
        report_snapshot: { fixture: 'preserve-me', time_zone: 'America/Chicago', amended: false },
      });
      expect(isDayClosedForWrites({ closeRow: close, roomOpen: store.settings.room_open })).toBe(true);
    } else {
      expect(store.closes).toEqual(priorCloses);
      expect(closed.body.data.sessions_ended).toBe(0);
    }

    const closesBeforeReopen = structuredClone(store.closes);
    const reopened = mockRes();
    await closeDay({ method: 'POST', headers: {}, body: { action: 'reopen_day' } }, reopened);
    expect(reopened.statusCode).toBe(200);
    expect(reopened.body.data.room_open).toBe(true);
    expectStatus(await preflight(), true);
    expect(store.settings.desk_customization).toEqual(openedDesk);
    expect(store.closes).toEqual(closesBeforeReopen);
    expect(isDayClosedForWrites({ closeRow: { id: 'fixture-close' }, roomOpen: store.settings.room_open })).toBe(false);
    expect(boundary.logAction).toHaveBeenCalledTimes(1);
    expect(boundary.logAudit.mock.calls.map(([entry]) => entry.action)).toEqual([
      action === 'force_close' ? 'force_close_room' : 'close_day',
      'reopen_day',
    ]);
  });
});

describe('status reads preserve access boundaries', () => {
  it('refuses a different venue before reading any room state', async () => {
    const res = await preflight({ venue_id: VENUE_ID + 1 });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('WRONG_VENUE');
    expect(boundary.client.recordedCalls).toEqual([]);
  });

  it('does not read room state when the authentication boundary refuses the request', async () => {
    boundary.staff = null;
    const res = await preflight();
    expect(res.statusCode).toBe(401);
    expect(boundary.client.recordedCalls).toEqual([]);
  });
});
