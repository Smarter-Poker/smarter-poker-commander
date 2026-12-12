/**
 * Wave 5D Regression Tests: Analytics, Activity, Churn Prediction & Exports
 * Proves every P0 bug fix, systemic auth + cross-venue isolation, and P1 Table Captain contract.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const state = vi.hoisted(() => ({
  staff: { id: 'staff-pin-1', venue_id: 42, role: 'manager', display_name: 'Floor Mgr' },
  tables: {},
  queries: [],
  orders: [],
  inserts: [],
  updates: [],
  upserts: [],
  uploads: [],
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async () => state.staff,
  guardManager: async () => state.staff,
  guardWriteStaff: async () => state.staff,
  verifyStaffSession: async () => ({ staff: state.staff }),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  LIMITS: { read: {}, write: {}, ai: {} },
  applyRateLimit: () => true,
}));

vi.mock('../../src/lib/commander/rateLimit', () => ({
  withRateLimit: (fn) => fn,
}));

vi.mock('../../src/lib/commander/audit', () => ({
  AuditActions: { EXPORT_REQUEST: 'export_request', EXPORT_DOWNLOAD: 'export_download' },
  logAction: async () => {},
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: () => {},
}));

vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: "America/Chicago", rolloverHour: 0 }),
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    storage: {
      from: (bucket) => ({
        upload: async (path, body, opts) => { state.uploads.push({ bucket, path, body: Buffer.from(body).toString('utf8'), opts }); return { data: { path }, error: null }; },
        download: async () => ({ data: null, error: { message: 'not in this suite' } }),
        remove: async (paths) => ({ data: paths.map((name) => ({ name })), error: null }),
      }),
    },
    from(table) {
      let projection = '*';
      let limitVal = null;
      let mode = 'select';
      let writePayload = null;
      const filters = [];

      const resolveRows = () => {
        if (mode === 'insert') {
          const row = { id: '00000000-0000-4000-8000-0000000000a1', ...writePayload };
          return { data: row, error: null, count: 1 };
        }
        if (mode === 'upsert') {
          return { data: writePayload, error: null, count: 1 };
        }
        if (mode === 'update') {
          return { data: writePayload, error: null, count: 1 };
        }
        const rows = state.tables[table] ?? [];
        const data = typeof rows === 'function' ? rows({ projection, filters, limitVal }) : rows;
        return { data, error: null, count: Array.isArray(data) ? data.length : (data ? 1 : 0) };
      };

      const q = {
        select(cols) {
          projection = cols;
          state.queries.push({ table, columns: cols });
          return q;
        },
        eq(col, val) { filters.push(['eq', col, val]); return q; },
        in(col, val) { filters.push(['in', col, val]); return q; },
        gte(col, val) { filters.push(['gte', col, val]); return q; },
        lte(col, val) { filters.push(['lte', col, val]); return q; },
        lt(col, val) { filters.push(['lt', col, val]); return q; },
        gt(col, val) { filters.push(['gt', col, val]); return q; },
        not(col, op, val) { filters.push(['not', col, op, val]); return q; },
        is(col, val) { filters.push(['is', col, val]); return q; },
        or(expr) { filters.push(['or', expr]); return q; },
        order(col, opts) { state.orders.push({ table, col, opts }); return q; },
        limit(n) { limitVal = n; return q; },
        range() { return q; },
        insert(val) { mode = 'insert'; writePayload = val; state.inserts.push({ table, payload: val }); return q; },
        update(val) { mode = 'update'; writePayload = val; state.updates.push({ table, payload: val }); return q; },
        upsert(val) { mode = 'upsert'; writePayload = val; state.upserts.push({ table, payload: val }); return q; },
        maybeSingle: async () => {
          const res = resolveRows();
          return { data: Array.isArray(res.data) ? (res.data[0] || null) : res.data, error: res.error };
        },
        then(resolve, reject) { return Promise.resolve(resolveRows()).then(resolve, reject); },
      };
      return q;
    },
  }),
}));

import dailyAnalyticsHandler, { computeMergedTableHours } from '../../pages/api/analytics/daily';
import playerAnalyticsHandler from '../../pages/api/analytics/players';
import activityApiHandler from '../../pages/api/activity';
import churnApiHandler, { computePlayerChurnRisk } from '../../pages/api/ai/churn-prediction';
import exportsApiHandler, { EXPORT_LIST_COLUMNS, EXPORT_ORDER_COLUMNS } from '../../pages/api/exports/index';
import exportDownloadHandler, { decodeExportPayload } from '../../pages/api/exports/[id]/download';
import hendonMobHandler, {
  buildHendonMobCSV,
  buildHendonMobJSON,
  resolveHendonPlayerNames,
  resolveHendonPrizePool,
} from '../../pages/api/exports/hendon-mob';

function mockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    headersSent: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; this.headersSent = true; return this; },
    send(data) { this.body = data; this.headersSent = true; return this; },
  };
}

function mockReq({ method = 'GET', query = {}, body = {}, headers = {} } = {}) {
  return {
    method,
    query,
    body,
    headers, // Notice: NO Authorization Bearer header — proves PIN-terminal sessions work!
    socket: { remoteAddress: '127.0.0.1' },
  };
}

const ROOT = join(__dirname, '..', '..');
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');

beforeEach(() => {
  state.staff = { id: 'staff-pin-1', venue_id: 42, role: 'manager', display_name: 'Floor Mgr' };
  state.tables = {};
  state.queries = [];
  state.orders = [];
  state.inserts = [];
  state.updates = [];
  state.upserts = [];
  state.uploads = [];
});

describe('Systemic Auth, PIN-Terminal Support, Cross-Venue Isolation & Cache-Control', () => {
  it('blocks cross-venue access with HTTP 403 and sets private no-store on all 7 API routes', async () => {
    // 1. analytics/daily
    let res = mockRes();
    await dailyAnalyticsHandler(mockReq({ query: { venue_id: '999' } }), res);
    expect(res.statusCode).toBe(403);
    expect(res.headers['cache-control']).toBe('private, no-store');

    // 2. analytics/players
    res = mockRes();
    await playerAnalyticsHandler(mockReq({ query: { venue_id: '999' } }), res);
    expect(res.statusCode).toBe(403);
    expect(res.headers['cache-control']).toBe('private, no-store');

    // 3. activity
    res = mockRes();
    await activityApiHandler(mockReq({ query: { venue_id: '999' } }), res);
    expect(res.statusCode).toBe(403);
    expect(res.headers['cache-control']).toBe('private, no-store');

    // 4. ai/churn-prediction (P0-66 cross-venue leak fix)
    res = mockRes();
    await churnApiHandler(mockReq({ query: { venue_id: '999' } }), res);
    expect(res.statusCode).toBe(403);
    expect(res.headers['cache-control']).toBe('private, no-store');

    // 5. exports/index
    res = mockRes();
    await exportsApiHandler(mockReq({ query: { venue_id: '999' } }), res);
    expect(res.statusCode).toBe(403);
    expect(res.headers['cache-control']).toBe('private, no-store');

    // 6. exports/hendon-mob
    state.tables.commander_tournaments = [{ id: 't-other', venue_id: 999, name: 'Other Club Main' }];
    res = mockRes();
    await hendonMobHandler(mockReq({ query: { tournament_id: 't-other' } }), res);
    expect(res.statusCode).toBe(403);
    expect(res.headers['cache-control']).toBe('private, no-store');

    // 7. exports/[id]/download
    state.tables.commander_export_jobs = [{
      id: 'job-other',
      venue_id: 999,
      export_type: 'players',
      format: 'csv',
      status: 'completed',
      file_url: 'data:text/csv;base64,YQ==',
    }];
    res = mockRes();
    await exportDownloadHandler(mockReq({ query: { id: 'job-other' } }), res);
    expect(res.statusCode).toBe(403);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('allows PIN-terminal sessions without Authorization Bearer header across analytics & exports', async () => {
    state.tables.commander_analytics_daily = [{ date: '2026-12-01', total_sessions: 14, unique_players: 10 }];
    let res = mockRes();
    await dailyAnalyticsHandler(mockReq({ query: { venue_id: '42', days: '7' } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.analytics).toHaveLength(1);

    state.tables.commander_player_stats = [];
    res = mockRes();
    await playerAnalyticsHandler(mockReq({ query: { venue_id: '42' } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.players).toEqual([]);
  });
});

describe('Churn Prediction P0 Fixes (Non-Mutating Sort, Last Session Factor 4, Sync Callback)', () => {
  it('P0-67: scores Factor 4 against MOST RECENT session, not oldest, and never mutates input array', () => {
    const now = new Date('2026-12-01T12:00:00Z');
    // Unsorted/descending array: oldest session was 15m (short), newest session was 240m (long)
    const sessions = [
      { check_in_at: '2026-11-30T12:00:00Z', total_time_minutes: 240 }, // LAST session (long!)
      { check_in_at: '2026-11-15T12:00:00Z', total_time_minutes: 200 },
      { check_in_at: '2026-10-01T12:00:00Z', total_time_minutes: 15 },  // OLDEST session (short!)
    ];
    const snapshot = sessions.map(s => s.check_in_at);

    const result = computePlayerChurnRisk(sessions, now);
    // Input array was NOT mutated in place
    expect(sessions.map(s => s.check_in_at)).toEqual(snapshot);
    // Most recent session was 240m, NOT 15m, so "Last Session Unusually Short" MUST NOT trigger
    expect(result.last_session_minutes).toBe(240);
    expect(result.factors).not.toContain('Last Session Unusually Short');

    // Now test the opposite: most recent session IS unusually short (20m vs ~200m avg)
    const shortLastSessions = [
      { check_in_at: '2026-10-01T12:00:00Z', total_time_minutes: 240 },
      { check_in_at: '2026-11-15T12:00:00Z', total_time_minutes: 240 },
      { check_in_at: '2026-11-30T12:00:00Z', total_time_minutes: 20 }, // LAST session is short
    ];
    const resultShort = computePlayerChurnRisk(shortLastSessions, now);
    expect(resultShort.last_session_minutes).toBe(20);
    expect(resultShort.factors).toContain('Last Session Unusually Short');
  });

  it('P0-69: churn-prediction API analyzes card-scanned club members from commander_table_sessions and enriches outreach state', async () => {
    const now = Date.now();
    state.tables.commander_player_sessions = [];
    state.tables.commander_table_sessions = [
      { member_id: 'mem-1', player_name: 'Card Scanner', started_at: new Date(now - 45 * 86400000).toISOString(), ended_at: new Date(now - 45 * 86400000 + 180 * 60000).toISOString() },
      { member_id: 'mem-1', player_name: 'Card Scanner', started_at: new Date(now - 35 * 86400000).toISOString(), ended_at: new Date(now - 35 * 86400000 + 180 * 60000).toISOString() },
    ];
    state.tables.commander_members = [
      { id: 'mem-1', user_id: null, first_name: 'Alice', last_name: 'Vegas', phone: '555-0100', email: 'alice@example.com', membership_tier: 'vip' },
    ];
    state.tables.commander_activity_log = [
      { member_id: 'mem-1', event_type: 'win_back_outreach', created_at: new Date(now - 2 * 86400000).toISOString(), metadata: {} },
    ];

    const res = mockRes();
    await churnApiHandler(mockReq({ query: { venue_id: '42', limit: '50' } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.predictions).toHaveLength(1);
    const p = res.body.data.predictions[0];
    expect(p.player_name).toBe('Alice Vegas');
    expect(p.member_id).toBe('mem-1');
    expect(p.phone).toBe('555-0100');
    expect(p.outreach_status).toBe('contacted');
    expect(p.risk_score).toBeGreaterThanOrEqual(40);
  });

  it('P0-65: churn-prediction.js wraps useCommanderSync callback and guards AbortSignal', () => {
    const src = readSrc('pages/commander/churn-prediction.js');
    const dialogSrc = readSrc('src/components/commander/churn/WinBackOfferDialog.jsx');
    expect(src).toMatch(/useCommanderSync\([^,]+,\s*\(\)\s*=>\s*fetchPredictions\(\)/);
    expect(src).not.toMatch(/useCommanderSync\([^,]+,\s*fetchPredictions\s*,/);
    expect(src).toMatch(/'aborted' in maybeSignal/);
    // R5 unified closed-loop win-back outreach attribution + WinBackOfferDialog comp dispatch
    expect(src).toContain('/api/commander/analytics/churn-outreach');
    expect(src).toContain('WinBackOfferDialog');
    expect(dialogSrc).toContain('/api/commander/ai/churn-winback');
    expect(dialogSrc).toContain('comp_amount');
  });
});

describe('Activity Feed P0 Fixes (commanderFetch, /api/commander/activity, apiShape unwrapping)', () => {
  it('P0-59..P0-64: activity.js uses commanderFetch (zero bare fetch), calls /api/commander/activity, and unwraps nested shapes', () => {
    const src = readSrc('pages/commander/activity.js');
    expect(src).not.toMatch(/\bfetch\s*\(/);
    expect(src).toContain("commanderFetch(`/api/commander/activity?");
    expect(src).toContain('apiData(incidentsJson).incidents');
    expect(src).toContain('apiData(membersJson).members');
    expect(src).toContain('<LoadError');
  });

  it('POST /api/activity enforces venue ownership and logs events scoped to staff venue', async () => {
    let res = mockRes();
    await activityApiHandler(mockReq({
      method: 'POST',
      body: { venue_id: 999, event_type: 'win_back_outreach', message: 'Cross Venue' },
    }), res);
    expect(res.statusCode).toBe(403);

    res = mockRes();
    await activityApiHandler(mockReq({
      method: 'POST',
      body: { venue_id: 42, event_type: 'win_back_outreach', message: 'Contacted Player' },
    }), res);
    expect(res.statusCode).toBe(201);
    expect(state.inserts[0].payload.venue_id).toBe(42);
  });
});

describe('Hendon Mob & Streaming Exports P0/P1 Fixes', () => {
  it('P0-72: Hendon Mob exports actual_prizepool, splits walk-in player_name, escapes CSV formulas, and has no 100-row cap', () => {
    const hendonSrc = readSrc('pages/api/exports/hendon-mob.js');
    expect(hendonSrc).not.toMatch(/\.limit\(\s*100\s*\)/);

    const exportsUiSrc = readSrc('pages/commander/exports.js');
    expect(exportsUiSrc).toContain('sort=desc');
    expect(exportsUiSrc).toContain('/api/commander/exports/${exp.id}/download');
    expect(exportsUiSrc).toContain('useCommanderSync');
    const tournament = {
      id: 't-100',
      venue_id: 42,
      name: 'Friday Deepstack',
      scheduled_start: '2026-11-28T23:00:00Z',
      buyin_amount: 200,
      buyin_fee: 40,
      current_entries: 150,
      guaranteed_pool: 0,
      actual_prizepool: 30000,
      tournament_type: 'freezeout',
      poker_venues: { name: 'Lodge Card Club', city: 'Round Rock', state: 'TX', country: 'USA', timezone: 'America/Chicago' },
    };
    const entries = [
      { finish_position: 1, player_name: 'Jane Walkin', payout_amount: 9500, profiles: null },
      { finish_position: 2, player_name: '=CMD()', payout_amount: 5500, profiles: null },
    ];

    expect(resolveHendonPrizePool(tournament, entries)).toBe(30000);
    expect(resolveHendonPlayerNames(entries[0])).toEqual({
      firstName: 'Jane',
      lastName: 'Walkin',
      displayName: 'Jane Walkin',
    });

    const csv = buildHendonMobCSV(tournament, entries);
    expect(csv).toContain('Prize Pool,30000');
    expect(csv).toContain('1,Jane,Walkin,Jane Walkin,9500');
    expect(csv).not.toContain('Unknown');
    expect(csv).toContain(`"'=CMD()"`);

    const json = buildHendonMobJSON(tournament, entries);
    expect(json.tournament.prize_pool).toBe(30000);
    expect(json.results[0].first_name).toBe('Jane');
    expect(json.results[0].last_name).toBe('Walkin');
  });

  it('P0-71 & P0-73: GET /api/exports omits file_url blobs, supports all 11 export types with real timestamp columns', async () => {
    expect(EXPORT_LIST_COLUMNS).not.toContain('file_url');
    expect(EXPORT_ORDER_COLUMNS).toEqual({
      players: 'updated_at',
      sessions: 'check_in_at',
      tournaments: 'scheduled_start',
      analytics: 'date',
      comps: 'created_at',
      audit_logs: 'created_at',
      promotions: 'created_at',
      cashier_ledger: 'created_at',
      member_roster: 'created_at',
      waitlist_history: 'created_at',
      tax_w2g: 'event_date',
    });

    state.tables.commander_export_jobs = [{
      id: 'exp-1',
      venue_id: 42,
      export_type: 'cashier_ledger',
      format: 'csv',
      status: 'completed',
      row_count: 12,
      file_url: 'data:text/csv;base64,SHOULD_BE_OMITTED',
    }];

    const res = mockRes();
    await exportsApiHandler(mockReq({ query: { venue_id: '42' } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.exports[0]).not.toHaveProperty('file_url');
    expect(res.body.exports[0].download_url).toBe('/api/commander/exports/exp-1/download');
  });

  it('P0-71 & P0-75: POST /api/exports rejects reversed date ranges, supports tax_w2g ordered by event_date, and never uses created_at on tax_w2g', async () => {
    let res = mockRes();
    await exportsApiHandler(mockReq({
      method: 'POST',
      body: { venue_id: 42, export_type: 'tax_w2g', date_from: '2026-12-10', date_to: '2026-12-01', format: 'csv' },
    }), res);
    expect(res.statusCode).toBe(400);

    state.tables.commander_export_jobs = [{
      id: '00000000-0000-4000-8000-0000000000a1',
      venue_id: 42,
      export_type: 'tax_w2g',
      format: 'csv',
      status: 'completed',
      date_from: '2026-01-01',
      date_to: '2026-12-31',
    }];
    state.tables.commander_tax_events = [{ id: 'tax-1', event_date: '2026-11-28', net_amount: 6000 }];

    res = mockRes();
    await exportsApiHandler(mockReq({
      method: 'POST',
      body: { venue_id: 42, export_type: 'tax_w2g', date_from: '2026-01-01', date_to: '2026-12-31', format: 'csv' },
    }), res);
    expect(res.statusCode).toBe(201);
    // Read in keyset pages on id, then sorted newest event first in memory.
    expect(state.orders).toContainEqual({
      table: 'commander_tax_events',
      col: 'id',
      opts: { ascending: true },
    });
    expect(state.orders.some((o) => o.table === 'commander_tax_events' && o.col === 'created_at')).toBe(false);
    expect(res.body.export).not.toHaveProperty('file_url');
    // The file went to private Storage, not to file_url.
    expect(state.uploads).toHaveLength(1);
    expect(state.uploads[0].bucket).toBe('commander-exports');
    expect(state.uploads[0].path).toBe('42/00000000-0000-4000-8000-0000000000a1.csv');
    const done = state.updates.find((u) => u.table === 'commander_export_jobs' && u.payload.status === 'completed');
    expect(done.payload.file_url).toBeNull();
    expect(done.payload.storage_path).toBe('42/00000000-0000-4000-8000-0000000000a1.csv');
  });

  it('P1-25: GET /api/exports/[id]/download streams decoded CSV attachment with proper headers', async () => {
    const csvText = 'id,amount\n1,500';
    const b64 = Buffer.from(csvText, 'utf8').toString('base64');
    state.tables.commander_export_jobs = [{
      id: 'exp-99',
      venue_id: 42,
      export_type: 'cashier_ledger',
      format: 'csv',
      status: 'completed',
      file_url: `data:text/csv;base64,${b64}`,
      created_at: '2026-12-01T15:00:00Z',
    }];

    expect(decodeExportPayload(`data:text/csv;base64,${b64}`).toString('utf8')).toBe(csvText);

    const res = mockRes();
    await exportDownloadHandler(mockReq({ query: { id: 'exp-99' } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="cashier_ledger_2026-12-01\.csv"$/);
    expect(res.body.toString('utf8')).toBe(csvText);
  });
});

describe('Daily Analytics Rollup & Merged Table Hours P0 Fixes', () => {
  it('merges overlapping player seat intervals so 9 seated players for 1h = 1.0 table hour (not 9h)', () => {
    const start = '2026-12-01T18:00:00Z';
    const end = '2026-12-01T19:00:00Z';
    const nineSeats = Array.from({ length: 9 }, (_, i) => ({
      table_number: 1,
      seat_number: i + 1,
      started_at: start,
      ended_at: end,
    }));
    expect(computeMergedTableHours(nineSeats)).toBe(1);
  });

  it('POST /api/analytics/daily computes and upserts full operational metrics', async () => {
    state.tables.commander_player_sessions = [
      { player_id: 'p1', check_in_at: '2026-12-01T20:00:00Z', total_time_minutes: 120, total_buyin: 500, games_played: ['NLHE'] },
    ];
    state.tables.commander_table_sessions = [
      { id: 'ts1', member_id: 'm1', table_number: 3, started_at: '2026-12-01T20:00:00Z', ended_at: '2026-12-01T22:00:00Z' },
    ];
    state.tables.commander_cash_transactions = [
      { type: 'time_purchase', amount: 40, voided_at: null },
      { type: 'buy_in', amount: 500, voided_at: null },
      { type: 'cash_out', amount: 300, voided_at: null },
      { type: 'time_purchase', amount: 999, voided_at: '2026-12-01T21:00:00Z' }, // voided -> excluded!
    ];
    state.tables.commander_tournaments = [{ id: 't1', current_entries: 20, buyin_fee: 25 }];
    state.tables.commander_promotion_awards = [{ id: 'a1', prize_value: 200 }];
    state.tables.commander_waitlist = [
      { id: 'w1', status: 'seated' },
      { id: 'w2', status: 'no_show' },
    ];
    state.tables.commander_incidents = [{ id: 'i1' }];

    const res = mockRes();
    await dailyAnalyticsHandler(mockReq({ method: 'POST', body: { venue_id: 42, date: '2026-12-01' } }), res);
    expect(res.statusCode).toBe(200);
    const written = state.upserts[0]?.payload;
    expect(written.table_hours).toBe(2);
    expect(written.time_revenue).toBe(40); // voided $999 excluded
    expect(written.tournament_fees).toBe(500);
    expect(written.cash_in).toBe(540);
    expect(written.cash_out).toBe(300);
    expect(written.net_drop).toBe(240);
    expect(written.waitlist_entries).toBe(2);
    expect(written.waitlist_seated).toBe(1);
    expect(written.waitlist_no_shows).toBe(1);
    expect(written.incidents_count).toBe(1);
    expect(written.peak_hour).toBe(14); // 20:00Z = 14:00 America/Chicago
    expect(written.nlhe_hours).toBe(2);
  });
});
